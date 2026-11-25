import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { MembershipAccess } from '../../merchants/merchants.public.js';
import { customerStatusOf, type OrderStatus } from '../domain/order-state.js';
import { OrderLifecycle, type TransitionResult } from './order-lifecycle.js';
import { orderNotFound } from './order.service.js';

export const REJECT_REASONS = [
  'OUT_OF_STOCK',
  'TOO_BUSY',
  'CLOSING',
  'CANNOT_PREPARE',
  'OTHER',
] as const;
export type RejectReason = (typeof REJECT_REASONS)[number];

export interface MerchantOrderSummary {
  id: string;
  status: OrderStatus;
  customerStatus: string;
  version: number;
  currency: string;
  payableMinor: string;
  paymentMethod: string;
  itemCount: number;
  placedAt: Date | null;
  acceptanceDeadline: Date | null;
  notes: string | null;
}

type ActionBody = { expectedStatus?: OrderStatus; reasonCode?: string; note?: string | null };

/**
 * Customer and merchant order actions (T-ORDER-005, D-007; merchant accept/reject/progress).
 * Every action is idempotent by Idempotency-Key and goes through {@link OrderLifecycle}.
 * Merchant actions need the `orders.handle` capability in the order's branch (404 outside it).
 */
@Injectable()
export class OrderActions {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly lifecycle: OrderLifecycle,
    private readonly access: MembershipAccess,
  ) {}

  /** D-007: customers cancel free of charge while the order is AWAITING_PAYMENT or PLACED. */
  async cancelByCustomer(
    customerId: string,
    orderId: string,
    body: { expectedStatus?: OrderStatus; note?: string | null },
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const owned = await this.prisma.order.count({ where: { id: orderId, customerId } });
    if (owned !== 1) throw orderNotFound();
    return this.run(
      `user:${customerId}`,
      `POST /api/v1/orders/${orderId}/cancel`,
      key,
      body,
      (tx) =>
        this.lifecycle.apply(tx, {
          orderId,
          to: 'CANCELLED',
          actor: { type: 'CUSTOMER', id: customerId },
          reasonCode: 'CUSTOMER_REQUEST',
          note: body.note,
          requestId: ctx.requestId,
          expectedStatus: body.expectedStatus,
        }),
    );
  }

  async merchant(
    principal: Principal,
    orderId: string,
    action: 'accept' | 'reject' | 'start-preparing' | 'ready',
    body: ActionBody,
    key: string,
    ctx: RequestContext,
  ): Promise<TransitionResult> {
    const order = await this.prisma.order.findUnique({
      where: { id: orderId },
      select: { storeId: true },
    });
    if (!order) throw orderNotFound();
    // Same answer (404) for another merchant's order and for an unknown id.
    await this.access.forStore(principal.userId, order.storeId, 'orders.handle', { write: true });
    const to: OrderStatus = {
      accept: 'ACCEPTED' as const,
      reject: 'REJECTED' as const,
      'start-preparing': 'PREPARING' as const,
      ready: 'READY' as const,
    }[action];
    return this.run(
      `user:${principal.userId}`,
      `POST /api/v1/merchant/orders/${orderId}/${action}`,
      key,
      body,
      (tx) =>
        this.lifecycle.apply(tx, {
          orderId,
          to,
          actor: { type: 'MERCHANT', id: principal.userId },
          reasonCode: action === 'reject' ? body.reasonCode : null,
          note: body.note,
          requestId: ctx.requestId,
          expectedStatus: body.expectedStatus,
        }),
    );
  }

  /** The branch's orders for the merchant portal (newest first, 100). */
  async listForStore(
    principal: Principal,
    storeId: string,
    status?: OrderStatus,
  ): Promise<MerchantOrderSummary[]> {
    await this.access.forStore(principal.userId, storeId, 'orders.handle', { write: false });
    const rows = await this.prisma.order.findMany({
      where: { storeId, ...(status ? { status } : {}) },
      orderBy: { createdAt: 'desc' },
      take: 100,
      include: { _count: { select: { items: true } } },
    });
    return rows.map((o) => ({
      id: o.id,
      status: o.status,
      customerStatus: customerStatusOf({ order: o.status }).customerStatus,
      version: o.version,
      currency: o.currency,
      payableMinor: o.payableMinor.toString(),
      paymentMethod: o.paymentMethod,
      itemCount: o._count.items,
      placedAt: o.placedAt,
      acceptanceDeadline: o.acceptanceDeadline,
      notes: o.notes,
    }));
  }

  private async run(
    scope: string,
    operation: string,
    key: string,
    body: unknown,
    work: (tx: TransactionClient) => Promise<TransitionResult>,
  ): Promise<TransitionResult> {
    const result = await this.idempotency.execute<TransitionResult>(
      { scope, operation, key, requestHash: hashRequest(body ?? {}) },
      async (tx) => ({ status: 200, body: await work(tx) }),
    );
    return result.body;
  }
}
