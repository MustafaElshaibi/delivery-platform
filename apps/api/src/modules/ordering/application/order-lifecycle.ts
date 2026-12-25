import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { DeliveryService } from '../../delivery/delivery.public.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { OnlinePaymentsService, PaymentsService } from '../../payments/payments.public.js';
import { PromotionRedemptions } from '../../promotions/promotions.public.js';
import {
  assertTransition,
  isTerminal,
  type OrderActor,
  orderStateConflict,
  type OrderStatus,
} from '../domain/order-state.js';

export interface TransitionInput {
  orderId: string;
  to: OrderStatus;
  actor: { type: OrderActor; id: string | null };
  reasonCode?: string | null;
  note?: string | null;
  requestId?: string | null;
  /** The state the caller's screen showed; a different current state is a 409 (stale view). */
  expectedStatus?: OrderStatus;
  /** Internal preflight version: concurrent revisions invalidate an in-flight acceptance. */
  expectedVersion?: number;
}

export interface TransitionResult {
  orderId: string;
  storeId: string;
  from: OrderStatus;
  to: OrderStatus;
  version: number;
}

/** Order states that end before handover: reservations are released and cash is voided. */
const ENDED_BEFORE_HANDOVER: OrderStatus[] = ['REJECTED', 'EXPIRED', 'CANCELLED'];

/**
 * The only way an order changes state (D-005, D-006, D-007). One transaction: the order row is
 * locked (`FOR UPDATE`), the transition and actor are validated, deadlines are compared with the
 * database clock, then the conditional update, the history row, the cross-domain effects and the
 * outbox event are written together. Accept and expiry lock the same row, so exactly one wins;
 * the `orders_guard` trigger enforces the same edges and deadlines again.
 */
@Injectable()
export class OrderLifecycle {
  constructor(
    private readonly prisma: PrismaService,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    private readonly onlinePayments: OnlinePaymentsService,
    private readonly outbox: OutboxWriter,
    private readonly deliveries: DeliveryService,
    private readonly merchants: MerchantQueries,
    private readonly redemptions: PromotionRedemptions,
  ) {}

  async apply(tx: TransactionClient, input: TransitionInput): Promise<TransitionResult> {
    const rows = await tx.$queryRaw<
      {
        status: OrderStatus;
        version: number;
        storeId: string;
        deadlinePassed: boolean | null;
        later: boolean;
        cancellationClosed: boolean | null;
        cancellationDeadline: Date | null;
      }[]
    >`
      SELECT status, version, store_id AS "storeId",
             (acceptance_deadline <= now()) AS "deadlinePassed",
             window_start IS NOT NULL AS later,
             (cancellation_deadline <= now()) AS "cancellationClosed",
             cancellation_deadline AS "cancellationDeadline"
        FROM orders WHERE id = ${input.orderId}::uuid FOR UPDATE`;
    const current = rows[0];
    if (!current) {
      throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    }
    if (input.expectedVersion !== undefined && input.expectedVersion !== current.version) {
      throw orderStateConflict(current.status, input.to);
    }
    if (input.expectedStatus && input.expectedStatus !== current.status) {
      throw orderStateConflict(current.status, input.to);
    }
    assertTransition(current.status, input.to, input.actor.type, input.reasonCode, current.later);
    // D-109: until the deadline the customer may still cancel, so nothing is prepared yet; after
    // it the customer's own cancellation is closed and support handles it.
    const customerAfterAcceptance =
      input.actor.type === 'CUSTOMER' && current.status === 'ACCEPTED' && input.to === 'CANCELLED';
    if (input.to === 'PREPARING' && current.later && !current.cancellationClosed) {
      throw new DomainError(
        'CONFLICT',
        'PREPARATION_TOO_EARLY',
        'This order is for later. It can be started once the customer can no longer cancel.',
        [{ field: 'cancellationDeadline', issue: current.cancellationDeadline!.toISOString() }],
      );
    }
    if (customerAfterAcceptance && current.cancellationClosed) {
      throw new DomainError(
        'CONFLICT',
        'CANCELLATION_DEADLINE_PASSED',
        'It is too late to cancel this order yourself. Contact support.',
      );
    }
    if (input.to === 'ACCEPTED' && current.deadlinePassed) {
      throw new DomainError(
        'CONFLICT',
        'ACCEPTANCE_DEADLINE_PASSED',
        'The time to accept this order has passed.',
      );
    }
    if (input.to === 'EXPIRED' && !current.deadlinePassed) {
      throw orderStateConflict(current.status, input.to);
    }

    if (
      input.to === 'ACCEPTED' &&
      (await tx.orderAmendment.count({ where: { orderId: input.orderId, status: 'PENDING' } }))
    ) {
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_PENDING',
        'The customer has not answered the amendment yet.',
      );
    }
    if (terminalStatus(input.to)) {
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      await tx.orderAmendment.updateMany({
        where: { orderId: input.orderId, status: 'PENDING' },
        data: { status: 'EXPIRED', decidedAt: clock!.now },
      });
    }

    const terminal = isTerminal(input.to);
    const version = current.version + 1;
    await tx.order.update({
      where: { id: input.orderId },
      data: {
        status: input.to,
        version,
        ...(terminal ? { closedReason: input.reasonCode ?? input.to, closedAt: new Date() } : {}),
      },
    });
    await tx.orderStatusHistory.create({
      data: {
        orderId: input.orderId,
        fromStatus: current.status,
        toStatus: input.to,
        actorType: input.actor.type,
        actorId: input.actor.id,
        reasonCode: input.reasonCode ?? null,
        note: input.note?.trim() || null,
        requestId: input.requestId ?? null,
      },
    });

    if (
      ENDED_BEFORE_HANDOVER.includes(input.to) &&
      (['PLACED', 'AWAITING_PAYMENT'].includes(current.status) || customerAfterAcceptance)
    ) {
      // Nothing was prepared yet: goods are usable (D-010) and no cash will be collected.
      const reason = input.reasonCode ?? input.to;
      await this.inventory.release(tx, input.orderId, reason);
      await this.payments.voidCash(tx, input.orderId, reason);
      // Online: void or expire the obligation; a captured order is flagged for the refund
      // flow (S4) and never blocks the cancellation.
      await this.onlinePayments.onOrderClosed(tx, input.orderId, {
        to: input.to,
        reasonCode: reason,
      });
    }

    // D-109: the customer's cancellation closes the delivery with the order, in this
    // transaction (lock order: order, then delivery). Staff cancellation does its own.
    if (customerAfterAcceptance) {
      await this.deliveries.cancelForOrder(tx, input.orderId, {
        type: 'CUSTOMER',
        id: input.actor.id!,
        reasonCode: input.reasonCode!,
      });
    }

    // ADR-0048: the discount's budget is spent when the order completes and comes back when it
    // ends any other way. The promotion row is locked last.
    if (input.to === 'COMPLETED') await this.redemptions.spend(tx, input.orderId);
    else if (terminal) await this.redemptions.release(tx, input.orderId);

    if (input.to === 'ACCEPTED') await this.createDelivery(tx, input.orderId);
    // D-110: "ready" never pulls a later order's courier search earlier.
    if (input.to === 'READY' && !current.later) {
      await this.deliveries.readyForPickup(tx, input.orderId);
    }

    await this.outbox.append(tx, {
      eventType: `order.${input.to.toLowerCase()}`,
      aggregateType: 'order',
      aggregateId: input.orderId,
      aggregateVersion: BigInt(version),
      payload: {
        orderId: input.orderId,
        storeId: current.storeId,
        from: current.status,
        to: input.to,
        reasonCode: input.reasonCode ?? null,
      },
      headers: input.requestId ? { requestId: input.requestId } : {},
    });
    return {
      orderId: input.orderId,
      storeId: current.storeId,
      from: current.status,
      to: input.to,
      version,
    };
  }

  /** Row 7 of the cross-domain matrix: acceptance creates the delivery in the same transaction. */
  private async createDelivery(tx: TransactionClient, orderId: string): Promise<void> {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const store = await this.merchants.storeContext(o.storeId, tx);
    if (!store) throw new Error(`store ${o.storeId} of order ${orderId} not found`);
    const clock = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    const revision = await tx.orderRevision.findFirst({
      where: { orderId },
      orderBy: { revisionNumber: 'desc' },
      select: { payableMinor: true },
    });
    await this.deliveries.createForOrder(tx, {
      orderId,
      storeId: o.storeId,
      merchantId: store.merchantId,
      marketId: o.marketId,
      cityId: store.cityId,
      serviceAreaId: o.serviceAreaId,
      mode: o.deliveryMode,
      acceptedAt: clock[0]!.now,
      prepTimeMinutes: o.prepTimeMinutes,
      pickup: store.location,
      dropoff: { lat: o.deliveryLat, lng: o.deliveryLng },
      expectedCashMinor:
        o.paymentMethod === 'CASH' ? (revision?.payableMinor ?? o.payableMinor) : 0n,
      paymentMethod: o.paymentMethod,
      currency: o.currency,
      later:
        o.windowStart && o.travelAllowanceMinutes !== null
          ? {
              windowStartsAt: o.windowStart,
              travelAllowanceMinutes: o.travelAllowanceMinutes,
            }
          : null,
    });
  }

  /**
   * D-006 expiry of one order whose acceptance deadline passed (job or sweeper). Idempotent:
   * an order that was accepted, cancelled or already expired is left alone.
   */
  async expireOne(orderId: string): Promise<boolean> {
    try {
      await this.prisma.$transaction((tx) =>
        this.apply(tx, {
          orderId,
          to: 'EXPIRED',
          actor: { type: 'SYSTEM', id: null },
          reasonCode: 'ACCEPTANCE_TIMEOUT',
        }),
      );
      return true;
    } catch (error) {
      if (
        error instanceof DomainError &&
        ['ORDER_STATE_CONFLICT', 'ORDER_NOT_FOUND', 'ORDER_ACTION_NOT_ALLOWED'].includes(error.code)
      ) {
        return false;
      }
      throw error;
    }
  }

  /** Sweeper (safety net, ~30 s): expires every overdue PLACED order, oldest first. */
  async expireDue(limit = 100): Promise<number> {
    const due = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT id FROM orders
       WHERE status = 'PLACED' AND acceptance_deadline <= now()
       ORDER BY acceptance_deadline
       LIMIT ${limit}`;
    let expired = 0;
    for (const { id } of due) {
      if (await this.expireOne(id)) expired += 1;
    }
    return expired;
  }
}

function terminalStatus(status: OrderStatus): boolean {
  return ['REJECTED', 'EXPIRED', 'CANCELLED', 'FULFILLMENT_FAILED'].includes(status);
}
