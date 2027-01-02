import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  type ArrivalDue,
  FulfilmentRegistry,
  type HandoverDetails,
  type OrderFulfilmentPort,
} from '../../delivery/delivery.public.js';
import { deliveryWindowOf } from './delivery-window.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import { CashPostingsService, OnlinePostingsService } from '../../payments/payments.public.js';
import { isEstablishedCustomer } from '../domain/customer-standing.js';
import { orderArrival } from '../domain/order-arrival.js';
import { isTerminal, type OrderStatus } from '../domain/order-state.js';
import { OrderLifecycle } from './order-lifecycle.js';
import { acceptedAtOf, acceptedAtQuery } from './order.service.js';

/** The order's arrival time as times; null before acceptance and for orders without one. */
function arrivalDue(o: {
  status: OrderStatus;
  history: { createdAt: Date }[];
  arrivalFromMinutes: number | null;
  arrivalToMinutes: number | null;
}): ArrivalDue | null {
  const a = orderArrival({ ...o, acceptedAt: acceptedAtOf(o) }, new Date());
  return a?.earliest && a.latest
    ? { earliest: a.earliest, latest: a.latest, isLate: a.isLate }
    : null;
}

/**
 * Ordering's side of the delivery port: delivery completes or fails orders inside its own
 * transaction without importing the ordering module (dependency points ordering → delivery).
 */
@Injectable()
export class OrderFulfilmentAdapter implements OrderFulfilmentPort, OnModuleInit {
  constructor(
    private readonly registry: FulfilmentRegistry,
    private readonly lifecycle: OrderLifecycle,
    private readonly postings: CashPostingsService,
    private readonly onlinePostings: OnlinePostingsService,
    private readonly policies: PolicyResolver,
    private readonly accounts: AccountQueries,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async customerRisk(
    db: TransactionClient,
    orderId: string,
    input: { causes: readonly string[]; lookbackDays: number },
  ): Promise<{ established: boolean; customerCausedFailures: number }> {
    const order = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true, marketId: true },
    });
    const [policy, account, completed, failures, clock] = await Promise.all([
      this.policies.require('customer.cash_orders', { marketId: order.marketId }, db),
      this.accounts.contact(order.customerId, db),
      db.order.count({ where: { customerId: order.customerId, status: 'COMPLETED' } }),
      // A failed delivery is the order's FULFILLMENT_FAILED step; its reason is the D-009 cause.
      db.$queryRaw<{ n: bigint }[]>`
        SELECT count(*) AS n
          FROM order_status_history h
          JOIN orders o ON o.id = h.order_id
         WHERE o.customer_id = ${order.customerId}::uuid
           AND h.to_status = 'FULFILLMENT_FAILED'
           AND h.reason_code = ANY(${[...input.causes]}::text[])
           AND h.created_at >= now() - make_interval(days => ${input.lookbackDays})`,
      db.$queryRaw<{ now: Date }[]>`SELECT now() AS now`,
    ]);
    if (!account) throw new Error(`customer ${order.customerId} has no account`);
    return {
      established: isEstablishedCustomer(policy, {
        completedOrders: completed,
        accountCreatedAt: account.createdAt,
        now: clock[0]!.now,
      }),
      customerCausedFailures: Number(failures[0]!.n),
    };
  }

  async lockOrder(tx: TransactionClient, orderId: string): Promise<string> {
    const rows = await tx.$queryRaw<{ status: string }[]>`
      SELECT status FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!rows[0])
      throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    return rows[0].status;
  }

  async trackingParties(db: TransactionClient, orderId: string) {
    const order = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true, status: true },
    });
    return { customerId: order.customerId, open: !isTerminal(order.status) };
  }

  async handover(db: TransactionClient, orderId: string): Promise<HandoverDetails> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { orderBy: { position: 'asc' } }, history: acceptedAtQuery },
    });
    return {
      orderStatus: o.status,
      contactName: o.contactName,
      contactPhone: o.contactPhone,
      addressLabel: o.addressLabel,
      addressDetails: o.addressDetails,
      courierNotes: o.courierNotes,
      deliveryInstructions: o.deliveryInstructions,
      items: o.items.map((i) => ({
        name: i.variantName ? `${i.productName} · ${i.variantName}` : i.productName,
        quantity: i.quantity,
      })),
      paymentMethod: o.paymentMethod,
      customerPaysWithMinor: o.customerPaysWithMinor,
      originalPayableMinor: o.payableMinor,
      deliveryWindow: deliveryWindowOf(o),
      arrival: arrivalDue(o),
    };
  }

  async paysWith(db: TransactionClient, orderId: string) {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        paymentMethod: true,
        customerPaysWithMinor: true,
        payableMinor: true,
        windowStart: true,
        windowEnd: true,
        windowTimeZone: true,
        status: true,
        arrivalFromMinutes: true,
        arrivalToMinutes: true,
        history: acceptedAtQuery,
      },
    });
    return {
      paymentMethod: o.paymentMethod,
      customerPaysWithMinor: o.customerPaysWithMinor,
      originalPayableMinor: o.payableMinor,
      deliveryWindow: deliveryWindowOf(o),
      arrival: arrivalDue(o),
    };
  }

  async customerOf(db: TransactionClient, orderId: string): Promise<string> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true },
    });
    return o.customerId;
  }

  async deliveryFee(
    db: TransactionClient,
    orderId: string,
  ): Promise<{ merchantId: string; deliveryFeeMinor: bigint; currency: string }> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: {
        merchantId: true,
        currency: true,
        deliveryFeeMinor: true,
        revisions: {
          orderBy: { revisionNumber: 'desc' },
          take: 1,
          select: { deliveryFeeMinor: true },
        },
      },
    });
    return {
      merchantId: o.merchantId,
      currency: o.currency,
      deliveryFeeMinor: o.revisions[0]?.deliveryFeeMinor ?? o.deliveryFeeMinor,
    };
  }

  /**
   * Delivered: the order is COMPLETED and, in the same transaction, the delivery is recorded in
   * the books from the order's financial snapshot (cash: T-PAY-CASH-003; online: P3). The books
   * follow the leg that delivered it (D-012): a platform courier's cash is platform custody even
   * on a STORE_FIRST branch; a merchant courier's cash is the merchant's.
   */
  async complete(
    tx: TransactionClient,
    orderId: string,
    _actorId: string | null,
    leg: 'STORE' | 'PLATFORM',
  ): Promise<void> {
    await this.lifecycle.apply(tx, {
      orderId,
      to: 'COMPLETED',
      actor: { type: 'SYSTEM', id: null },
      reasonCode: 'DELIVERED',
    });
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    const revision = await tx.orderRevision.findFirst({
      where: { orderId },
      orderBy: { revisionNumber: 'desc' },
    });
    const snapshot = {
      orderId,
      marketId: o.marketId,
      currency: o.currency,
      merchantId: o.merchantId,
      commissionBaseMinor: revision?.commissionBaseMinor ?? o.commissionBaseMinor,
      commissionMinor: revision?.commissionMinor ?? o.commissionMinor,
      platformDiscountMinor: revision?.platformDiscountMinor ?? o.platformDiscountMinor,
      deliveryFeeMinor: revision?.deliveryFeeMinor ?? o.deliveryFeeMinor,
      serviceFeeMinor: revision?.serviceFeeMinor ?? o.serviceFeeMinor,
      taxMinor: revision?.taxMinor ?? o.taxMinor,
      exactPayableMinor: revision?.exactPayableMinor ?? o.exactPayableMinor,
      cashRoundingMinor: revision?.cashRoundingMinor ?? o.cashRoundingMinor,
      payableMinor: revision?.payableMinor ?? o.payableMinor,
    };
    const platform = { ...snapshot, deliveryMode: 'PLATFORM_ONLY' as const };
    if (leg === 'PLATFORM') {
      if (o.paymentMethod === 'CASH') await this.postings.postCashDelivered(tx, platform);
      else await this.onlinePostings.postCompleted(tx, platform);
      return;
    }
    if (o.deliveryMode === 'PLATFORM_ONLY') {
      throw new Error(`order ${orderId} cannot be completed on the store leg`);
    }
    // D-056: a store courier delivered an order paid online, so only the commission is ours.
    if (o.paymentMethod === 'ONLINE') {
      await this.onlinePostings.postCompleted(tx, { ...snapshot, deliveryMode: o.deliveryMode });
      return;
    }
    await this.postings.postCashDeliveredByMerchant(tx, {
      ...snapshot,
      deliveryMode: o.deliveryMode,
    });
  }

  async fail(
    tx: TransactionClient,
    orderId: string,
    reasonCode: string,
    actorId: string | null,
  ): Promise<void> {
    await this.lifecycle.apply(tx, {
      orderId,
      to: 'FULFILLMENT_FAILED',
      actor: { type: actorId ? 'SUPPORT' : 'SYSTEM', id: actorId },
      reasonCode,
    });
  }
}
