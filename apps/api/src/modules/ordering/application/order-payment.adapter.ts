import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { InventoryService } from '../../inventory/inventory.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  OrderPaymentRegistry,
  type LockedOrder,
  type OrderPaymentPort,
  type PaymentCancelReason,
  type RefundLineSuggestion,
} from '../../payments/payments.public.js';
import { refundSuggestions } from '../domain/refund-suggestion.js';
import { revisionLines } from '../domain/order-revision.js';
import { OrderLifecycle } from './order-lifecycle.js';

/**
 * Ordering's side of the payments port (ADR-0036 §1). Payments never imports ordering: this
 * adapter registers itself at startup (in the API and in the worker) like `OrderFulfilmentAdapter`.
 */
@Injectable()
export class OrderPaymentAdapter implements OrderPaymentPort, OnModuleInit {
  constructor(
    private readonly registry: OrderPaymentRegistry,
    private readonly lifecycle: OrderLifecycle,
    private readonly inventory: InventoryService,
    private readonly merchants: MerchantQueries,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async lockOrder(tx: TransactionClient, orderId: string): Promise<LockedOrder> {
    const rows = await tx.$queryRaw<
      {
        status: string;
        version: number;
        customerId: string;
        merchantId: string;
        marketId: string;
        currency: string;
        paymentDeadline: Date | null;
        payable: bigint;
        now: Date;
      }[]
    >`
      SELECT o.status, o.version, o.customer_id AS "customerId", o.merchant_id AS "merchantId", o.market_id AS "marketId",
             o.currency, o.payment_deadline AS "paymentDeadline",
             COALESCE(
               (SELECT r.payable_minor FROM order_revisions r
                 WHERE r.order_id = o.id ORDER BY r.revision_number DESC LIMIT 1),
               o.payable_minor) AS payable,
             now() AS now
        FROM orders o WHERE o.id = ${orderId}::uuid FOR UPDATE OF o`;
    const r = rows[0];
    if (!r) throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
    return {
      status: r.status,
      version: r.version,
      customerId: r.customerId,
      merchantId: r.merchantId,
      marketId: r.marketId,
      currency: r.currency,
      paymentDeadline: r.paymentDeadline,
      effectivePayableMinor: r.payable,
      now: r.now,
    };
  }

  async statusOf(
    db: TransactionClient,
    orderId: string,
  ): Promise<{ status: string; currency: string } | null> {
    return db.order.findUnique({
      where: { id: orderId },
      select: { status: true, currency: true },
    });
  }

  async customerOf(db: TransactionClient, orderId: string): Promise<string | null> {
    const o = await db.order.findUnique({ where: { id: orderId }, select: { customerId: true } });
    return o?.customerId ?? null;
  }

  async refundSuggestions(db: TransactionClient, orderId: string): Promise<RefundLineSuggestion[]> {
    const o = await db.order.findUnique({
      where: { id: orderId },
      include: {
        items: { orderBy: { position: 'asc' } },
        revisions: { orderBy: { revisionNumber: 'desc' }, take: 1 },
      },
    });
    if (o?.status !== 'COMPLETED') return [];
    const money = o.revisions[0] ?? o;
    if (money.merchantDiscountMinor + money.platformDiscountMinor === 0n) return [];
    const revised = new Map(
      o.revisions[0] ? revisionLines(o.revisions[0].lines).map((l) => [l.orderItemId, l]) : [],
    );
    return refundSuggestions({
      fundedBy: money.merchantDiscountMinor > 0n ? 'MERCHANT' : 'PLATFORM',
      commissionMinor: money.commissionMinor,
      lines: o.items.map((i) => {
        const line = revised.get(i.id);
        return {
          orderItemId: i.id,
          quantity: line?.quantity ?? i.quantity,
          lineTotalMinor: line ? BigInt(line.lineTotalMinor) : i.lineTotalMinor,
          discountShareMinor: line ? BigInt(line.discountShareMinor) : i.discountShareMinor,
        };
      }),
    });
  }

  async dueForPaymentDeadline(db: TransactionClient, limit: number): Promise<string[]> {
    const rows = await db.$queryRaw<{ id: string }[]>`
      SELECT id::text AS id FROM orders
       WHERE status = 'AWAITING_PAYMENT' AND payment_deadline <= now()
       ORDER BY payment_deadline, id
       LIMIT ${limit}`;
    return rows.map((r) => r.id);
  }

  /**
   * AWAITING_PAYMENT → PLACED. The acceptance clock starts now (database time, D-006), so a slow
   * payment never shortens the merchant's window; the same `order.placed` event a cash order emits
   * schedules the acceptance expiry.
   */
  async markPaid(tx: TransactionClient, orderId: string): Promise<void> {
    const o = await tx.order.findUniqueOrThrow({ where: { id: orderId } });
    if (o.status !== 'AWAITING_PAYMENT') {
      throw new DomainError(
        'CONFLICT',
        'ORDER_STATE_CONFLICT',
        'This order is no longer waiting for payment.',
      );
    }
    const store = await this.merchants.storeContext(o.storeId, tx);
    if (!store) throw new Error(`store ${o.storeId} of order ${orderId} not found`);
    const acceptance = await this.policies.require(
      'order.acceptance',
      {
        marketId: o.marketId,
        cityId: store.cityId,
        merchantId: o.merchantId,
        storeId: o.storeId,
      },
      tx,
    );
    const version = o.version + 1;
    const updated = await tx.$queryRaw<{ acceptanceDeadline: Date; reminderAt: Date }[]>`
      UPDATE orders
         SET status = 'PLACED', version = ${version},
             placed_at = now(),
             acceptance_deadline = now() + make_interval(mins => ${acceptance.timeoutMinutes}),
             reminder_at = now() + make_interval(mins => ${acceptance.reminderMinutes}),
             updated_at = now()
       WHERE id = ${orderId}::uuid AND status = 'AWAITING_PAYMENT' AND version = ${o.version}
       RETURNING acceptance_deadline AS "acceptanceDeadline", reminder_at AS "reminderAt"`;
    const row = updated[0];
    if (!row) {
      throw new DomainError(
        'CONFLICT',
        'ORDER_STATE_CONFLICT',
        'This order is no longer waiting for payment.',
      );
    }
    await tx.orderStatusHistory.create({
      data: {
        orderId,
        fromStatus: 'AWAITING_PAYMENT',
        toStatus: 'PLACED',
        actorType: 'SYSTEM',
        actorId: null,
        reasonCode: 'PAYMENT_CAPTURED',
      },
    });
    // Stock is held for good once paid: the payment-deadline expiry is removed.
    await this.inventory.clearDeadline(tx, orderId);
    await this.outbox.append(tx, {
      eventType: 'order.placed',
      aggregateType: 'order',
      aggregateId: orderId,
      aggregateVersion: BigInt(version),
      payload: {
        orderId,
        storeId: o.storeId,
        acceptanceDeadline: row.acceptanceDeadline.toISOString(),
        reminderAt: row.reminderAt.toISOString(),
      },
      headers: {},
    });
  }

  async cancelForPayment(
    tx: TransactionClient,
    orderId: string,
    reason: PaymentCancelReason,
  ): Promise<void> {
    await this.lifecycle.apply(tx, {
      orderId,
      to: 'CANCELLED',
      actor: { type: 'SYSTEM', id: null },
      reasonCode: reason,
    });
  }
}
