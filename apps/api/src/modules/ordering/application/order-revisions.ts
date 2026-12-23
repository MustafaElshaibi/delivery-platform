import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { InventoryService, unitKey } from '../../inventory/inventory.public.js';
import { effectiveMinimumOrder, MerchantQueries } from '../../merchants/merchants.public.js';
import { OnlinePaymentsService, PaymentsService } from '../../payments/payments.public.js';
import { PromotionRedemptions } from '../../promotions/promotions.public.js';
import {
  computeOrderRevision,
  revisionLines,
  type UnavailableLine,
} from '../domain/order-revision.js';
import { orderStateConflict, type OrderActor, type OrderStatus } from '../domain/order-state.js';
import { OrderLifecycle, type TransitionResult } from './order-lifecycle.js';
const orderNotFound = () =>
  new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');

/** D-015 merchant availability, serialized with acceptance and expiry by the order row lock. */
@Injectable()
export class OrderRevisions {
  constructor(
    private readonly prisma: PrismaService,
    private readonly lifecycle: OrderLifecycle,
    private readonly policies: PolicyResolver,
    private readonly merchants: MerchantQueries,
    private readonly inventory: InventoryService,
    private readonly payments: PaymentsService,
    private readonly onlinePayments: OnlinePaymentsService,
    private readonly outbox: OutboxWriter,
    private readonly redemptions: PromotionRedemptions,
  ) {}

  async unavailable(
    tx: TransactionClient,
    orderId: string,
    actorId: string,
    body: { expectedStatus?: OrderStatus; items: UnavailableLine[] },
    expectedVersion: number,
    requestId?: string,
    options?: { applyAsk?: boolean; actorType?: OrderActor },
  ): Promise<TransitionResult> {
    const [locked] = await tx.$queryRaw<
      { status: OrderStatus; version: number; deadlinePassed: boolean }[]
    >`
      SELECT status, version, acceptance_deadline <= now() AS "deadlinePassed"
      FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!locked) throw orderNotFound();
    if (locked.version !== expectedVersion) throw orderStateConflict(locked.status, 'PLACED');
    if (body.expectedStatus && body.expectedStatus !== locked.status)
      throw orderStateConflict(locked.status, 'PLACED');
    if (locked.status !== 'PLACED') throw orderStateConflict(locked.status, 'PLACED');
    if (locked.deadlinePassed)
      throw new DomainError(
        'CONFLICT',
        'ACCEPTANCE_DEADLINE_PASSED',
        'The time to change this order has passed.',
      );
    if (
      !options?.applyAsk &&
      (await tx.orderAmendment.count({ where: { orderId, status: 'PENDING' } }))
    ) {
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_PENDING',
        'The customer has not answered the amendment yet.',
      );
    }
    const order = await tx.order.findUniqueOrThrow({
      where: { id: orderId },
      include: {
        items: { include: { options: true }, orderBy: { position: 'asc' } },
        revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
      },
    });
    const amendmentPolicy =
      order.missingItemsPolicy === 'ASK_ME' && !options?.applyAsk
        ? await this.policies.get('ordering.amendments', { marketId: order.marketId }, tx)
        : null;
    if (order.missingItemsPolicy === 'ASK_ME' && !options?.applyAsk && !amendmentPolicy) {
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_POLICY_NOT_CONFIGURED',
        'Customer amendments are not configured for this market.',
      );
    }
    if (!order.missingItemsPolicy) {
      throw new DomainError(
        'CONFLICT',
        'MISSING_ITEMS_POLICY_REQUIRED',
        'This older order has no missing-items preference. Reject it if items cannot be supplied.',
      );
    }
    if (body.items.length === 0)
      throw new DomainError(
        'INVALID_INPUT',
        'UNAVAILABLE_ITEMS_EMPTY',
        'Select an unavailable item.',
      );
    if (order.missingItemsPolicy === 'CANCEL_ORDER') {
      // Validate IDs and quantities even though the policy cancels rather than re-prices.
      validateQuantities(order.items, order.revisions[0]?.lines, body.items);
      return this.lifecycle.apply(tx, {
        orderId,
        to: 'CANCELLED',
        actor: { type: 'MERCHANT', id: actorId },
        reasonCode: 'UNAVAILABLE_CANCEL_POLICY',
        requestId,
      });
    }
    const current = validateQuantities(order.items, order.revisions[0]?.lines, body.items);
    const store = await this.merchants.storeContext(order.storeId, tx);
    if (!store) throw orderNotFound();
    const floor = await this.policies.get(
      'order.minimum',
      { marketId: order.marketId, cityId: store.cityId, serviceAreaId: order.serviceAreaId },
      tx,
    );
    const minimum = effectiveMinimumOrder(store.minimumOrderMinor, floor) ?? 0n;
    const market = await tx.market.findUniqueOrThrow({
      where: { id: order.marketId },
      select: { cashRoundingMinor: true },
    });
    const pricing = {
      currency: order.currency,
      marketId: order.marketId,
      deliveryFeeMinor: order.deliveryFeeMinor,
      commission: {
        strategy: order.commissionStrategy,
        rateBps: order.commissionRateBps,
        fixedMinor: order.commissionFixedMinor,
      },
      // Online pays the exact total; only cash is rounded to the market increment (D-003a).
      paymentMethod: order.paymentMethod,
      cashRoundingMinor: order.paymentMethod === 'CASH' ? market.cashRoundingMinor : 0n,
      minimumOrderMinor: minimum,
    };
    const snapshot = order.items.map((i) => ({
      id: i.id,
      quantity: i.quantity,
      unitPriceMinor: i.unitPriceMinor,
      optionPricesMinor: i.options.map((op) => op.priceMinor),
      discountShareMinor: i.discountShareMinor,
    }));
    const fundedBy =
      order.merchantDiscountMinor > 0n
        ? ('MERCHANT' as const)
        : order.platformDiscountMinor > 0n
          ? ('PLATFORM' as const)
          : null;
    let result = computeOrderRevision(
      snapshot,
      current,
      body.items,
      pricing,
      order.payableMinor,
      fundedBy,
    );
    if (amendmentPolicy && result.minimumFailed) {
      result = computeOrderRevision(
        snapshot,
        current,
        body.items,
        { ...pricing, minimumOrderMinor: 0n },
        order.payableMinor,
        fundedBy,
      );
    }
    if (!result.components) {
      const reasonCode = result.minimumFailed
        ? 'UNAVAILABLE_MINIMUM_NOT_MET'
        : 'UNAVAILABLE_NOTHING_REMAINS';
      return this.lifecycle.apply(tx, {
        orderId,
        to: 'CANCELLED',
        actor: { type: options?.actorType ?? 'MERCHANT', id: actorId },
        reasonCode,
        requestId,
      });
    }
    const c = result.components;
    let pricedLineIndex = 0;
    const lines = order.items.map((i) => {
      const quantity = result.quantities.get(i.id) ?? 0;
      const priced = quantity > 0 ? pricedLineIndex++ : null;
      return {
        orderItemId: i.id,
        quantity,
        lineTotalMinor: priced === null ? '0' : c.lineTotals[priced]!.minor.toString(),
        discountShareMinor: priced === null ? '0' : c.lineDiscounts[priced]!.toString(),
      };
    });
    if (amendmentPolicy) {
      const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
      const deadlineAt = new Date(
        Math.min(
          clock!.now.getTime() + amendmentPolicy.responseSeconds * 1000,
          order.acceptanceDeadline?.getTime() ?? Number.POSITIVE_INFINITY,
        ),
      );
      await tx.orderAmendment.create({
        data: {
          orderId,
          status: 'PENDING',
          onExpiry: amendmentPolicy.onExpiry,
          promotionId: order.promotionId,
          lines,
          unavailableItems: body.items.map((i) => ({
            orderItemId: i.orderItemId,
            unavailableQuantity: i.unavailableQuantity,
          })),
          itemsSubtotalMinor: c.itemsSubtotal.minor,
          merchantDiscountMinor: c.merchantDiscounts.minor,
          platformDiscountMinor: c.platformDiscounts.minor,
          commissionBaseMinor: c.commissionBase.minor,
          commissionMinor: c.commission.minor,
          deliveryFeeMinor: c.deliveryFee.minor,
          serviceFeeMinor: c.serviceFee.minor,
          taxMinor: c.tax.minor,
          exactPayableMinor: c.exactPayable.minor,
          cashRoundingMinor: c.cashRoundingMinor,
          payableMinor: c.payable.minor,
          deadlineAt,
        },
      });
      const version = locked.version + 1;
      await tx.order.update({ where: { id: orderId }, data: { version } });
      await tx.orderStatusHistory.create({
        data: {
          orderId,
          fromStatus: 'PLACED',
          toStatus: 'PLACED',
          actorType: 'MERCHANT',
          actorId,
          reasonCode: 'AMENDMENT_REQUESTED',
          requestId,
        },
      });
      await this.outbox.append(tx, {
        eventType: 'order.amendment_requested',
        aggregateType: 'order',
        aggregateId: orderId,
        aggregateVersion: BigInt(version),
        payload: {
          orderId,
          storeId: order.storeId,
          to: 'PLACED',
          deadlineAt: deadlineAt.toISOString(),
        },
        headers: requestId ? { requestId } : {},
      });
      return { orderId, storeId: order.storeId, from: 'PLACED', to: 'PLACED', version };
    }
    const revisionNumber = (order.revisions[0]?.revisionNumber ?? 0) + 1;
    const revision = await tx.orderRevision.create({
      data: {
        orderId,
        revisionNumber,
        promotionId: order.promotionId,
        lines,
        reasonCode: 'UNAVAILABLE_ITEMS_REMOVED',
        actorId,
        itemsSubtotalMinor: c.itemsSubtotal.minor,
        merchantDiscountMinor: c.merchantDiscounts.minor,
        platformDiscountMinor: c.platformDiscounts.minor,
        commissionBaseMinor: c.commissionBase.minor,
        commissionMinor: c.commission.minor,
        deliveryFeeMinor: c.deliveryFee.minor,
        serviceFeeMinor: c.serviceFee.minor,
        taxMinor: c.tax.minor,
        exactPayableMinor: c.exactPayable.minor,
        cashRoundingMinor: c.cashRoundingMinor,
        payableMinor: c.payable.minor,
      },
    });
    if (order.inventoryMode === 'TRACKED') {
      const stock = await this.inventory.itemsFor(
        tx,
        order.storeId,
        order.items
          .filter((i) => i.productId !== null)
          .map((i) => ({ productId: i.productId!, variantId: i.variantId })),
      );
      const releases = new Map<string, number>();
      for (const item of body.items) {
        const line = order.items.find((i) => i.id === item.orderItemId)!;
        const stockItem = stock.get(unitKey(line.productId!, line.variantId));
        if (!stockItem)
          throw new DomainError(
            'CONFLICT',
            'RESERVATION_STATE_CONFLICT',
            'Stock reservation is missing.',
          );
        releases.set(
          stockItem.itemId,
          (releases.get(stockItem.itemId) ?? 0) + item.unavailableQuantity,
        );
      }
      for (const [itemId, quantity] of releases)
        await this.inventory.releasePartial(tx, {
          orderId,
          itemId,
          quantity,
          reason: 'UNAVAILABLE_ITEMS_REMOVED',
        });
    }
    // The money follows in this same transaction: a failure rolls the whole revision back.
    if (order.paymentMethod === 'CASH') {
      await this.payments.reviseExpectedCash(tx, orderId, c.payable.minor);
    } else {
      await this.onlinePayments.onRevisionApproved(tx, orderId, revision.id, c.payable.minor);
    }
    // The reservation falls with the discount; the promotion row is locked last (ADR-0048).
    await this.redemptions.reduce(
      tx,
      orderId,
      c.merchantDiscounts.minor + c.platformDiscounts.minor,
    );
    const version = locked.version + 1;
    await tx.order.update({ where: { id: orderId }, data: { version } });
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: 'PLACED',
        toStatus: 'PLACED',
        actorType: options?.actorType ?? 'MERCHANT',
        actorId,
        reasonCode: 'UNAVAILABLE_ITEMS_REMOVED',
        requestId,
      },
    });
    await this.outbox.append(tx, {
      eventType: 'order.revised',
      aggregateType: 'order',
      aggregateId: orderId,
      aggregateVersion: BigInt(version),
      payload: {
        orderId,
        storeId: order.storeId,
        to: 'PLACED',
        revisionNumber,
        payableMinor: c.payable.minor.toString(),
      },
      headers: requestId ? { requestId } : {},
    });
    return { orderId, storeId: order.storeId, from: 'PLACED', to: 'PLACED', version };
  }

  async respond(
    tx: TransactionClient,
    orderId: string,
    customerId: string,
    decision: 'approve' | 'decline',
    /** What the caller's screen showed; either may be left out. */
    shown: { expectedStatus?: OrderStatus; amendmentId?: string },
    requestId?: string,
  ): Promise<TransitionResult> {
    const [locked] = await tx.$queryRaw<
      {
        status: OrderStatus;
        version: number;
        customerId: string;
        storeId: string;
        deadlinePassed: boolean;
      }[]
    >`
      SELECT status, version, customer_id AS "customerId", store_id AS "storeId",
        acceptance_deadline <= now() AS "deadlinePassed"
      FROM orders WHERE id = ${orderId}::uuid FOR UPDATE`;
    if (!locked || locked.customerId !== customerId) throw orderNotFound();
    if (shown.expectedStatus && shown.expectedStatus !== locked.status)
      throw orderStateConflict(locked.status, 'PLACED');
    if (locked.status !== 'PLACED') throw orderStateConflict(locked.status, 'PLACED');
    if (locked.deadlinePassed)
      throw new DomainError(
        'CONFLICT',
        'ACCEPTANCE_DEADLINE_PASSED',
        'The order acceptance time has passed.',
      );
    const amendment = await tx.orderAmendment.findFirst({ where: { orderId, status: 'PENDING' } });
    if (!amendment)
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_NOT_PENDING',
        'No amendment is waiting for a response.',
      );
    // Consent is for one proposal: a later one must be shown before it can be answered.
    if (shown.amendmentId && shown.amendmentId.toLowerCase() !== amendment.id)
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_CHANGED',
        'The store has proposed a different change. Read the order again.',
      );
    const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
    if (amendment.deadlineAt <= clock!.now)
      throw new DomainError(
        'CONFLICT',
        'AMENDMENT_DEADLINE_PASSED',
        'The response deadline has passed.',
      );
    await tx.orderAmendment.update({
      where: { id: amendment.id },
      data: {
        status: decision === 'approve' ? 'APPROVED' : 'DECLINED',
        decidedAt: clock!.now,
        decidedBy: customerId,
      },
    });
    if (decision === 'decline')
      return this.lifecycle.apply(tx, {
        orderId,
        to: 'CANCELLED',
        actor: { type: 'CUSTOMER', id: customerId },
        reasonCode: 'AMENDMENT_DECLINED',
        requestId,
      });
    const items = parseUnavailable(amendment.unavailableItems);
    return this.unavailable(
      tx,
      orderId,
      customerId,
      { expectedStatus: 'PLACED', items },
      locked.version,
      requestId,
      { applyAsk: true, actorType: 'CUSTOMER' },
    );
  }

  async expireOne(amendmentId: string): Promise<boolean> {
    try {
      return await this.prisma.$transaction(async (tx) => {
        const found = await tx.orderAmendment.findUnique({
          where: { id: amendmentId },
          select: { orderId: true },
        });
        if (!found) return false;
        const [locked] = await tx.$queryRaw<
          {
            status: OrderStatus;
            version: number;
            storeId: string;
            customerId: string;
            acceptancePassed: boolean;
          }[]
        >`
          SELECT status, version, store_id AS "storeId", customer_id AS "customerId",
            acceptance_deadline <= now() AS "acceptancePassed"
          FROM orders WHERE id = ${found.orderId}::uuid FOR UPDATE`;
        if (!locked || locked.status !== 'PLACED' || locked.acceptancePassed) return false;
        const amendment = await tx.orderAmendment.findUnique({ where: { id: amendmentId } });
        if (!amendment || amendment.status !== 'PENDING') return false;
        const [clock] = await tx.$queryRaw<{ now: Date }[]>`SELECT now() AS now`;
        if (amendment.deadlineAt > clock!.now) return false;
        await tx.orderAmendment.update({
          where: { id: amendmentId },
          data: { status: 'EXPIRED', decidedAt: clock!.now },
        });
        if (amendment.onExpiry === 'CANCEL') {
          await this.lifecycle.apply(tx, {
            orderId: found.orderId,
            to: 'CANCELLED',
            actor: { type: 'SYSTEM', id: null },
            reasonCode: 'AMENDMENT_RESPONSE_TIMEOUT',
          });
        } else {
          await this.unavailable(
            tx,
            found.orderId,
            locked.customerId,
            { expectedStatus: 'PLACED', items: parseUnavailable(amendment.unavailableItems) },
            locked.version,
            undefined,
            { applyAsk: true, actorType: 'SYSTEM' },
          );
        }
        return true;
      });
    } catch (error) {
      if (
        error instanceof DomainError &&
        ['ORDER_STATE_CONFLICT', 'AMENDMENT_NOT_PENDING'].includes(error.code)
      )
        return false;
      throw error;
    }
  }

  async expireDue(limit = 100): Promise<number> {
    const due = await this.prisma.$queryRaw<{ id: string }[]>`
      SELECT a.id FROM order_amendments a JOIN orders o ON o.id = a.order_id
      WHERE a.status = 'PENDING' AND a.deadline_at <= now() AND o.status = 'PLACED'
        AND o.acceptance_deadline > now()
      ORDER BY a.deadline_at LIMIT ${limit}`;
    let count = 0;
    for (const row of due) if (await this.expireOne(row.id)) count += 1;
    return count;
  }
}

function parseUnavailable(value: unknown): UnavailableLine[] {
  if (!Array.isArray(value)) throw new Error('Invalid persisted amendment items');
  return value.map((item: unknown) => {
    if (
      typeof item !== 'object' ||
      item === null ||
      !('orderItemId' in item) ||
      !('unavailableQuantity' in item) ||
      typeof item.orderItemId !== 'string' ||
      typeof item.unavailableQuantity !== 'number'
    )
      throw new Error('Invalid persisted amendment item');
    return { orderItemId: item.orderItemId, unavailableQuantity: item.unavailableQuantity };
  });
}

function validateQuantities(
  items: readonly { id: string; quantity: number }[],
  lines: unknown,
  unavailable: readonly UnavailableLine[],
): Map<string, number> {
  const effective = lines
    ? new Map(revisionLines(lines).map((l) => [l.orderItemId, l.quantity]))
    : new Map(items.map((i) => [i.id, i.quantity]));
  const seen = new Set<string>();
  for (const item of unavailable) {
    const available = effective.get(item.orderItemId);
    if (
      seen.has(item.orderItemId) ||
      available === undefined ||
      !Number.isInteger(item.unavailableQuantity) ||
      item.unavailableQuantity < 1 ||
      item.unavailableQuantity > available
    ) {
      throw new DomainError(
        'INVALID_INPUT',
        'UNAVAILABLE_QUANTITY_INVALID',
        'Unavailable quantities must match remaining order items.',
      );
    }
    seen.add(item.orderItemId);
  }
  return effective;
}
