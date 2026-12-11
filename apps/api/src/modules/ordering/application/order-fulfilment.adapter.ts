import { Injectable, type OnModuleInit } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  FulfilmentRegistry,
  type HandoverDetails,
  type OrderFulfilmentPort,
} from '../../delivery/delivery.public.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { AccountQueries } from '../../identity/identity.public.js';
import { CashPostingsService, OnlinePostingsService } from '../../payments/payments.public.js';
import { isEstablishedCustomer } from '../domain/customer-standing.js';
import { OrderLifecycle } from './order-lifecycle.js';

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

  async handover(db: TransactionClient, orderId: string): Promise<HandoverDetails> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { orderBy: { position: 'asc' } } },
    });
    return {
      orderStatus: o.status,
      contactName: o.contactName,
      contactPhone: o.contactPhone,
      addressLabel: o.addressLabel,
      addressDetails: o.addressDetails,
      courierNotes: o.courierNotes,
      items: o.items.map((i) => ({
        name: i.variantName ? `${i.productName} · ${i.variantName}` : i.productName,
        quantity: i.quantity,
      })),
    };
  }

  async customerOf(db: TransactionClient, orderId: string): Promise<string> {
    const o = await db.order.findUniqueOrThrow({
      where: { id: orderId },
      select: { customerId: true },
    });
    return o.customerId;
  }

  /**
   * Delivered: the order is COMPLETED and, in the same transaction, the cash delivery is recorded
   * in the books from the order's financial snapshot (cash: T-PAY-CASH-003; online: P3).
   */
  async complete(tx: TransactionClient, orderId: string, _actorId: string | null): Promise<void> {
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
      deliveryMode: o.deliveryMode,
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
    if (o.paymentMethod === 'CASH') await this.postings.postCashDelivered(tx, snapshot);
    else await this.onlinePostings.postCompleted(tx, snapshot);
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
