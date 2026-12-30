import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { Permission, type Principal, type RequestContext } from '../../identity/identity.public.js';
import {
  allocationBalances,
  manualRefundLimit,
  PROPOSAL_EXPIRY_HOURS,
  refundableMinor,
  type ManualReason,
  type RefundAllocation,
  type RefundLiability,
} from '../domain/refunds.js';
import { CASH_OVERPAYMENT_REASON, ITEM_CLAIM_REASON } from '../domain/cash-refunds.js';
import { type CashChain, CashRefundsService } from './cash-refunds.service.js';
import { OnlinePostingsService } from './online-postings.service.js';
import { OrderPaymentRegistry } from './order-payment.port.js';
import { recordTransition } from './payment-records.js';
import { type LockedChain, RefundsService, refundLimitExceeded } from './refunds.service.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';

export type RefundRequestStatus = 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'CANCELLED';

export interface RefundRequestView {
  id: string;
  orderId: string;
  paymentId: string;
  method: 'PROVIDER' | 'CASH';
  /** Null for a cash proposal. */
  attemptId: string | null;
  currency: string;
  amountMinor: string;
  reasonCode: string;
  note: string;
  status: RefundRequestStatus;
  supersedesRefundId: string | null;
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
  refundId: string | null;
  version: number;
}

export interface AllocationInput {
  merchantPayableReversalMinor: string;
  commissionReversalMinor: string;
  deliveryFeeReversalMinor: string;
  platformDiscountReversalMinor: string;
  platformAbsorbedMinor: string;
}

type Request = NonNullable<Awaited<ReturnType<TransactionClient['refundRequest']['findUnique']>>>;
type Actor = { principal: Principal; ctx: RequestContext };
/** Exactly one of `chain` (provider) and `cash` is set, by the proposal's method. */
type LockedRequest = { request: Request; chain?: LockedChain; cash?: CashChain };

export interface OrderRefundView {
  id: string;
  method: 'PROVIDER' | 'CASH';
  status: string;
  amountMinor: string;
  currency: string;
  origin: string;
  reasonCode: string;
  createdAt: Date;
  settledAt: Date | null;
  supersedesRefundId: string | null;
}

export interface OrderRefundsView {
  orderId: string;
  currency: string;
  refundableMinor: string | null;
  refundableMethod: 'PROVIDER' | 'CASH' | null;
  refunds: OrderRefundView[];
  lineSuggestions?: {
    orderItemId: string;
    quantity: number;
    refundMinor: string;
    allocation: Record<keyof RefundAllocation, string>;
  }[];
}

const notFound = () =>
  new DomainError('NOT_FOUND', 'REFUND_REQUEST_NOT_FOUND', 'This refund proposal does not exist.');
const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);

function view(r: Request): RefundRequestView {
  return {
    id: r.id,
    orderId: r.orderId,
    paymentId: r.paymentId,
    method: r.method as 'PROVIDER' | 'CASH',
    attemptId: r.attemptId,
    currency: r.currency,
    amountMinor: r.amountMinor.toString(),
    reasonCode: r.reasonCode,
    note: r.note,
    status: r.status as RefundRequestStatus,
    supersedesRefundId: r.supersedesRefundId,
    proposedBy: r.proposedBy,
    proposedAt: r.proposedAt,
    decidedBy: r.decidedBy,
    decidedAt: r.decidedAt,
    decisionNote: r.decisionNote,
    refundId: r.refundId,
    version: r.version,
  };
}

/**
 * Manual (discretionary) refunds with four eyes (ADR-0036 §2.4, §6.2): one person proposes, a
 * DIFFERENT user (by id, even a super admin) approves; approval creates the refund (R1) in the same
 * transaction. The proposer-is-not-decider rule is also a database CHECK. Every action is audited.
 * Lock order: order → payment → attempt → request.
 */
@Injectable()
export class RefundRequestsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrderPaymentRegistry,
    private readonly refunds: RefundsService,
    private readonly audit: AuditLogService,
    private readonly cashRefunds: CashRefundsService,
    private readonly onlinePostings: OnlinePostingsService,
  ) {}

  /** Newest proposal first; `cursor` is the last row of the previous page. */
  async list(filter: {
    status?: RefundRequestStatus;
    orderId?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Paged<RefundRequestView>> {
    const { status, orderId, cursor, limit = CAPPED_PAGE_SIZE } = filter;
    const after = cursor
      ? await this.prisma.refundRequest.findUnique({
          where: { id: cursor },
          select: { id: true, proposedAt: true },
        })
      : null;
    if (cursor && !after) throw unknownCursor();
    const rows = await this.prisma.refundRequest.findMany({
      where: {
        ...(status ? { status } : {}),
        ...(orderId ? { orderId } : {}),
        ...(after
          ? {
              OR: [
                { proposedAt: { lt: after.proposedAt } },
                { proposedAt: after.proposedAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      orderBy: [{ proposedAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    return pageOfRows(rows, limit, view);
  }

  /**
   * Every refund of an order's payments and what a new proposal may ask for now. Information only,
   * read without locks: the proposal checks again under its own.
   */
  async ofOrder(orderId: string): Promise<OrderRefundsView> {
    return this.prisma.$transaction(
      async (tx) => {
        const order = await this.orders.get().statusOf(tx, orderId);
        if (!order) {
          throw new DomainError('NOT_FOUND', 'ORDER_NOT_FOUND', 'This order does not exist.');
        }
        const refunds = await tx.refund.findMany({
          where: { orderId },
          orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
        });
        const open = await this.refundable(tx, orderId, order.status);
        const suggested = await this.orders.get().refundSuggestions(tx, orderId);
        return {
          orderId,
          currency: order.currency,
          refundableMinor: open ? open.minor.toString() : null,
          refundableMethod: open ? open.method : null,
          // Only when there is something to propose.
          ...(suggested.length
            ? {
                lineSuggestions: suggested.map((line) => ({
                  orderItemId: line.orderItemId,
                  quantity: line.quantity,
                  refundMinor: line.refundMinor.toString(),
                  allocation: {
                    merchantPayableReversalMinor:
                      line.allocation.merchantPayableReversalMinor.toString(),
                    commissionReversalMinor: line.allocation.commissionReversalMinor.toString(),
                    deliveryFeeReversalMinor: line.allocation.deliveryFeeReversalMinor.toString(),
                    platformDiscountReversalMinor:
                      line.allocation.platformDiscountReversalMinor.toString(),
                    platformAbsorbedMinor: line.allocation.platformAbsorbedMinor.toString(),
                  },
                })),
              }
            : {}),
          refunds: refunds.map((r) => ({
            id: r.id,
            method: r.method as 'PROVIDER' | 'CASH',
            status: r.status,
            amountMinor: r.amountMinor.toString(),
            currency: r.currency,
            origin: r.origin,
            reasonCode: r.reasonCode,
            createdAt: r.createdAt,
            settledAt: r.settledAt,
            supersedesRefundId: r.supersedesRefundId,
          })),
        };
      },
      { isolationLevel: 'RepeatableRead' },
    );
  }

  /** The method and the largest amount a new proposal would accept; null when none would be. */
  private async refundable(
    tx: TransactionClient,
    orderId: string,
    orderStatus: string,
  ): Promise<{ method: 'PROVIDER' | 'CASH'; minor: bigint } | null> {
    const payments = await tx.payment.findMany({ where: { orderId } });
    const online = payments.find((p) => p.method === 'ONLINE');
    if (online?.primaryAttemptId) {
      const attempt = await tx.paymentAttempt.findUniqueOrThrow({
        where: { id: online.primaryAttemptId },
      });
      const limit = manualRefundLimit(orderStatus, attempt);
      if ('limitMinor' in limit && limit.limitMinor > 0n) {
        return { method: 'PROVIDER', minor: limit.limitMinor };
      }
    }
    const cash = payments.find((p) => p.method === 'CASH');
    const minor = cash ? await this.cashRefunds.refundableCashMinor(tx, cash) : 0n;
    return minor > 0n ? { method: 'CASH', minor } : null;
  }

  propose(
    orderId: string,
    input: {
      attemptId?: string;
      amountMinor: string;
      reasonCode: ManualReason;
      note: string;
      supersedesRefundId?: string;
    },
    key: string,
    actor: Actor,
  ): Promise<RefundRequestView> {
    return this.once(
      actor,
      `POST /api/v1/admin/orders/${orderId}/refund-requests`,
      key,
      input,
      201,
      (tx) => this.proposeInTx(tx, orderId, input, actor),
    );
  }

  /**
   * A cash refund of the overpayment a courier kept (§6.4, S7): the same four eyes, decided on the
   * same routes. Nothing is owed until a different person approves.
   */
  proposeCash(
    orderId: string,
    input: { amountMinor: string; note: string; supersedesRefundId?: string },
    key: string,
    actor: Actor,
  ): Promise<RefundRequestView> {
    return this.once(
      actor,
      `POST /api/v1/admin/orders/${orderId}/cash-refund-requests`,
      key,
      input,
      201,
      (tx) => this.proposeCashInTx(tx, orderId, input, actor),
    );
  }

  approve(
    id: string,
    input: { expectedVersion: number; note?: string; allocation?: AllocationInput },
    key: string,
    actor: Actor,
  ): Promise<RefundRequestView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refund-requests/${id}/approve`,
      key,
      input,
      200,
      (tx) => this.approveInTx(tx, id, input, actor),
    );
  }

  reject(
    id: string,
    input: { expectedVersion: number; note: string },
    key: string,
    actor: Actor,
  ): Promise<RefundRequestView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refund-requests/${id}/reject`,
      key,
      input,
      200,
      (tx) => this.decideInTx(tx, id, 'REJECTED', input, actor),
    );
  }

  cancel(
    id: string,
    input: { expectedVersion: number },
    key: string,
    actor: Actor,
  ): Promise<RefundRequestView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refund-requests/${id}/cancel`,
      key,
      input,
      200,
      (tx) => this.cancelInTx(tx, id, input, actor),
    );
  }

  private async once<T>(
    actor: Actor,
    operation: string,
    key: string,
    body: unknown,
    status: number,
    work: (tx: TransactionClient) => Promise<T>,
  ): Promise<T> {
    const result = await this.idempotency.execute<T>(
      {
        scope: `user:${actor.principal.userId}`,
        operation,
        key,
        requestHash: hashRequest(body),
      },
      async (tx) => ({ status, body: await work(tx) }),
    );
    return result.body;
  }

  // ── propose ─────────────────────────────────────────────────────────────────

  private async proposeInTx(
    tx: TransactionClient,
    orderId: string,
    input: {
      attemptId?: string;
      amountMinor: string;
      reasonCode: ManualReason;
      note: string;
      supersedesRefundId?: string;
    },
    actor: Actor,
  ): Promise<RefundRequestView> {
    const amountMinor = BigInt(input.amountMinor);
    const found = await tx.payment.findFirst({ where: { orderId, method: 'ONLINE' } });
    if (!found)
      throw new DomainError('NOT_FOUND', 'PAYMENT_NOT_FOUND', 'This order has no online payment.');
    const attemptId = input.attemptId ?? found.primaryAttemptId;
    if (!attemptId) {
      throw conflict('REFUND_NOT_ALLOWED', 'This order has no captured online payment to refund.');
    }
    const chain = await this.refunds.lockChainForAttempt(tx, attemptId);
    const { order, payment, attempt } = chain;
    if (payment.id !== found.id)
      throw conflict('REFUND_NOT_ALLOWED', 'This attempt belongs to another order.');
    const limit = manualRefundLimit(order.status, attempt);
    if ('refusal' in limit) {
      throw limit.refusal === 'ORDER_OPEN'
        ? conflict(
            'USE_CANCELLATION',
            'Cancel the order instead: it is not completed or closed yet.',
          )
        : conflict(
            'REFUND_NOT_ALLOWED',
            "Only the order's own captured payment can be refunded by proposal.",
          );
    }
    if (amountMinor > limit.limitMinor) throw refundLimitExceeded();
    if (input.supersedesRefundId) {
      await this.assertSupersedable(tx, input.supersedesRefundId, attempt.id, amountMinor);
    }
    const row = await tx.refundRequest.create({
      data: {
        paymentId: payment.id,
        attemptId: attempt.id,
        orderId: payment.orderId,
        marketId: payment.marketId,
        currency: attempt.currency,
        amountMinor,
        reasonCode: input.reasonCode,
        note: input.note.trim(),
        supersedesRefundId: input.supersedesRefundId ?? null,
        proposedBy: actor.principal.userId,
      },
    });
    await this.record(tx, 'PROPOSED', null, row, actor);
    return view(row);
  }

  private async proposeCashInTx(
    tx: TransactionClient,
    orderId: string,
    input: { amountMinor: string; note: string; supersedesRefundId?: string },
    actor: Actor,
  ): Promise<RefundRequestView> {
    const amountMinor = BigInt(input.amountMinor);
    const { payment } = await this.cashRefunds.lockCashChain(tx, orderId);
    const { supersedes } = await this.cashRefunds.assertRefundable(tx, payment, {
      amountMinor,
      supersedesRefundId: input.supersedesRefundId ?? null,
    });
    const row = await tx.refundRequest.create({
      data: {
        paymentId: payment.id,
        method: 'CASH',
        orderId: payment.orderId,
        marketId: payment.marketId,
        currency: payment.currency,
        amountMinor,
        // A retry of a claim's failed payment keeps the claim.
        reasonCode: supersedes?.itemClaimId ? ITEM_CLAIM_REASON : CASH_OVERPAYMENT_REASON,
        itemClaimId: supersedes?.itemClaimId ?? null,
        note: input.note.trim(),
        supersedesRefundId: input.supersedesRefundId ?? null,
        proposedBy: actor.principal.userId,
      },
    });
    await this.record(tx, 'PROPOSED', null, row, actor);
    return view(row);
  }

  /** A superseding refund continues ONE failed refund; never while its chain is under review. */
  private async assertSupersedable(
    tx: TransactionClient,
    refundId: string,
    attemptId: string,
    amountMinor: bigint,
    exceptRequestId?: string,
  ): Promise<void> {
    const prev = await tx.refund.findUnique({ where: { id: refundId } });
    if (!prev || prev.attemptId !== attemptId || prev.status !== 'FAILED') {
      throw conflict(
        'REFUND_NOT_SUPERSEDABLE',
        'Only a failed refund of this payment can be retried.',
      );
    }
    if (prev.amountMinor !== amountMinor) {
      throw conflict('REFUND_NOT_SUPERSEDABLE', "A retry must repeat the failed refund's amount.");
    }
    const successor = await tx.refund.findFirst({ where: { supersedesRefundId: refundId } });
    const pending = await tx.refundRequest.count({
      where: {
        supersedesRefundId: refundId,
        status: { in: ['PROPOSED', 'APPROVED'] },
        ...(exceptRequestId ? { id: { not: exceptRequestId } } : {}),
      },
    });
    if (successor || pending > 0) {
      throw conflict('REFUND_NOT_SUPERSEDABLE', 'This failed refund already has a retry.');
    }
    // A late success after FAILED (the provider paid it after all) must be understood first:
    // the reserve was released, so a retry could refund the customer twice.
    const chain = await tx.refund.findMany({
      where: { rootRefundId: prev.rootRefundId },
      select: { id: true },
    });
    const underReview = await tx.paymentReconciliationCase.count({
      where: {
        subjectType: 'REFUND',
        subjectId: { in: chain.map((c) => c.id) },
        kind: { in: ['STATE_CONFLICT', 'REFUND_UNKNOWN', 'REFUND_FAILED_AFTER_SUCCESS'] },
        status: { not: 'RESOLVED' },
      },
    });
    if (underReview > 0) {
      throw conflict(
        'REFUND_CHAIN_UNDER_REVIEW',
        'This refund has an open review case: resolve it first.',
      );
    }
  }

  // ── approve ─────────────────────────────────────────────────────────────────

  /** Takes the money locks of the proposal's method, then the proposal. */
  private async lockRequest(tx: TransactionClient, id: string): Promise<LockedRequest> {
    const first = await tx.refundRequest.findUnique({ where: { id } });
    if (!first) throw notFound();
    const locked =
      first.method === 'CASH'
        ? { cash: await this.cashRefunds.lockCashChain(tx, first.orderId) }
        : { chain: await this.refunds.lockChainForAttempt(tx, first.attemptId!) };
    await tx.$queryRaw`SELECT id FROM refund_requests WHERE id = ${id}::uuid FOR UPDATE`;
    return { ...locked, request: await tx.refundRequest.findUniqueOrThrow({ where: { id } }) };
  }

  private open(request: Request, expectedVersion: number): void {
    if (request.status !== 'PROPOSED') {
      throw conflict('REFUND_REQUEST_NOT_OPEN', 'This proposal was already decided.');
    }
    if (request.version !== expectedVersion) {
      throw conflict('VERSION_CONFLICT', 'The proposal changed. Reload and try again.');
    }
  }

  private async approveInTx(
    tx: TransactionClient,
    id: string,
    input: { expectedVersion: number; note?: string; allocation?: AllocationInput },
    actor: Actor,
  ): Promise<RefundRequestView> {
    const { request, chain, cash } = await this.lockRequest(tx, id);
    this.open(request, input.expectedVersion);
    if (request.proposedBy === actor.principal.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'A different person must decide your proposal.',
      );
    }
    if (cash) return this.approveCash(tx, request, cash, input, actor);
    const { order, attempt } = chain!;
    if (request.amountMinor > refundableMinor(attempt.capturedMinor, attempt.refundReservedMinor)) {
      throw refundLimitExceeded();
    }
    if (await this.refunds.hasOpenReviewCase(tx, attempt.id)) {
      throw conflict(
        'REFUND_ATTEMPT_UNDER_REVIEW',
        'This payment has an open refund review case: resolve it before approving another refund.',
      );
    }
    let liability: RefundLiability;
    let supersedes: { id: string; rootRefundId: string } | undefined;
    let allocation: RefundAllocation | undefined;
    if (request.supersedesRefundId) {
      // The chain already has its liability: this refund posts none (§2.3).
      await this.assertSupersedable(
        tx,
        request.supersedesRefundId,
        attempt.id,
        request.amountMinor,
        request.id,
      );
      const prev = await tx.refund.findUniqueOrThrow({ where: { id: request.supersedesRefundId } });
      supersedes = { id: prev.id, rootRefundId: prev.rootRefundId };
      liability = prev.liability as RefundLiability;
    } else if (order.status === 'COMPLETED') {
      // D-032: who bears a post-completion refund is the approver's explicit choice. No default.
      if (!input.allocation) {
        throw new DomainError(
          'INVALID_INPUT',
          'ALLOCATION_REQUIRED',
          'State who bears this refund (allocation): it is not decided by default.',
        );
      }
      allocation = parseAllocation(input.allocation);
      if (!allocationBalances(request.amountMinor, allocation)) {
        throw new DomainError(
          'INVALID_INPUT',
          'ALLOCATION_UNBALANCED',
          'The allocation does not add up to the refund plus the discount reversal.',
        );
      }
      // D-056: a store courier's delivery fee was never the platform's income; it is the store's
      // to give back (merchantPayableReversalMinor).
      if (
        allocation.deliveryFeeReversalMinor > 0n &&
        (await this.onlinePostings.completedByStoreCourier(tx, request.paymentId))
      ) {
        throw new DomainError(
          'INVALID_INPUT',
          'ALLOCATION_DELIVERY_FEE_NOT_PLATFORM',
          'The store delivered this order and received its delivery fee. Put that amount in the merchant part.',
        );
      }
      liability = 'COMPLETED';
    } else {
      liability = 'PREPAYMENT';
    }
    const created = await this.refunds.createRefund(tx, chain!, {
      amountMinor: request.amountMinor,
      origin: 'MANUAL',
      reasonCode: request.reasonCode as ManualReason,
      liability,
      refundRequestId: request.id,
      ...(supersedes ? { supersedes } : {}),
      ...(allocation ? { allocation } : {}),
      actor: { type: 'USER', id: actor.principal.userId },
      source: 'ADMIN',
      requestId: actor.ctx.requestId ?? null,
    });
    return this.markApproved(tx, request, created.refundId, input.note, actor, {
      ...(allocation ? { allocation: input.allocation as unknown as object } : {}),
    });
  }

  private async approveCash(
    tx: TransactionClient,
    request: Request,
    cash: CashChain,
    input: { note?: string; allocation?: AllocationInput },
    actor: Actor,
  ): Promise<RefundRequestView> {
    if (input.allocation) {
      throw new DomainError(
        'INVALID_INPUT',
        'ALLOCATION_NOT_APPLICABLE',
        "An overpayment refund has no allocation: it is the customer's own money.",
      );
    }
    const { supersedes } = await this.cashRefunds.assertRefundable(tx, cash.payment, {
      amountMinor: request.amountMinor,
      supersedesRefundId: request.supersedesRefundId,
      exceptRequestId: request.id,
    });
    const refundId = await this.cashRefunds.createRefund(tx, cash, {
      amountMinor: request.amountMinor,
      refundRequestId: request.id,
      ...(supersedes ? { supersedes } : {}),
      actorId: actor.principal.userId,
      requestId: actor.ctx.requestId ?? null,
    });
    return this.markApproved(tx, request, refundId, input.note, actor);
  }

  private async markApproved(
    tx: TransactionClient,
    request: Request,
    refundId: string,
    note: string | undefined,
    actor: Actor,
    extra: { allocation?: object } = {},
  ): Promise<RefundRequestView> {
    const { id } = request;
    const updated = await tx.refundRequest.updateMany({
      where: { id, status: 'PROPOSED', version: request.version },
      data: {
        status: 'APPROVED',
        decidedBy: actor.principal.userId,
        decidedAt: new Date(),
        decisionNote: note?.trim() || null,
        refundId,
        ...extra,
        version: { increment: 1 },
      },
    });
    if (updated.count !== 1)
      throw conflict('REFUND_REQUEST_NOT_OPEN', 'This proposal was already decided.');
    const row = await tx.refundRequest.findUniqueOrThrow({ where: { id } });
    await this.record(tx, 'APPROVED', 'PROPOSED', row, actor, { refundId });
    return view(row);
  }

  // ── reject, cancel ──────────────────────────────────────────────────────────

  private async decideInTx(
    tx: TransactionClient,
    id: string,
    to: 'REJECTED',
    input: { expectedVersion: number; note: string },
    actor: Actor,
  ): Promise<RefundRequestView> {
    const { request } = await this.lockRequest(tx, id);
    this.open(request, input.expectedVersion);
    if (request.proposedBy === actor.principal.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'A different person must decide your proposal.',
      );
    }
    const note = input.note.trim();
    if (note.length < 3) {
      throw new DomainError('INVALID_INPUT', 'NOTE_REQUIRED', 'Say why the proposal is rejected.');
    }
    await tx.refundRequest.update({
      where: { id },
      data: {
        status: to,
        decidedBy: actor.principal.userId,
        decidedAt: new Date(),
        decisionNote: note,
        version: { increment: 1 },
      },
    });
    const row = await tx.refundRequest.findUniqueOrThrow({ where: { id } });
    await this.record(tx, to, 'PROPOSED', row, actor);
    return view(row);
  }

  private async cancelInTx(
    tx: TransactionClient,
    id: string,
    input: { expectedVersion: number },
    actor: Actor,
  ): Promise<RefundRequestView> {
    const { request } = await this.lockRequest(tx, id);
    this.open(request, input.expectedVersion);
    // The proposer, or anyone who may approve.
    if (
      request.proposedBy !== actor.principal.userId &&
      !actor.principal.permissions.has(Permission.REFUNDS_APPROVE)
    ) {
      throw new DomainError(
        'FORBIDDEN',
        'FORBIDDEN',
        'Only the proposer or an approver can cancel this.',
      );
    }
    await tx.refundRequest.update({
      where: { id },
      data: {
        status: 'CANCELLED',
        cancelledBy: actor.principal.userId,
        cancelledAt: new Date(),
        cancelReason: 'CANCELLED_BY_USER',
        version: { increment: 1 },
      },
    });
    const row = await tx.refundRequest.findUniqueOrThrow({ where: { id } });
    await this.record(tx, 'CANCELLED', 'PROPOSED', row, actor);
    return view(row);
  }

  /** Hourly: proposals older than the expiry are cancelled by the system. Returns how many. */
  async expireProposals(limit = 200): Promise<number> {
    const hours = PROPOSAL_EXPIRY_HOURS;
    return this.prisma.$transaction(async (tx) => {
      const due = await tx.$queryRaw<{ id: string; payment_id: string }[]>`
        SELECT id::text AS id, payment_id::text AS payment_id FROM refund_requests
         WHERE status = 'PROPOSED' AND proposed_at < now() - make_interval(hours => ${hours})
         ORDER BY proposed_at LIMIT ${limit} FOR UPDATE SKIP LOCKED`;
      for (const r of due) {
        await tx.refundRequest.update({
          where: { id: r.id },
          data: {
            status: 'CANCELLED',
            cancelledAt: new Date(),
            cancelReason: 'EXPIRED_PROPOSAL',
            version: { increment: 1 },
          },
        });
        await recordTransition(tx, {
          subjectType: 'REFUND_REQUEST',
          subjectId: r.id,
          paymentId: r.payment_id,
          from: 'PROPOSED',
          to: 'CANCELLED',
          actor: { type: 'SYSTEM' },
          source: 'SYSTEM',
          reasonCode: 'EXPIRED_PROPOSAL',
        });
      }
      return due.length;
    });
  }

  private async record(
    tx: TransactionClient,
    to: RefundRequestStatus,
    from: RefundRequestStatus | null,
    row: Request,
    actor: Actor,
    extra: Record<string, string> = {},
  ): Promise<void> {
    await recordTransition(tx, {
      subjectType: 'REFUND_REQUEST',
      subjectId: row.id,
      paymentId: row.paymentId,
      from,
      to,
      actor: { type: 'USER', id: actor.principal.userId },
      source: 'ADMIN',
      reasonCode: to === 'PROPOSED' ? row.reasonCode : `REQUEST_${to}`,
      requestId: actor.ctx.requestId ?? null,
    });
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `payments.refund_${to.toLowerCase()}`,
        resourceType: 'refund_request',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: {
          orderId: row.orderId,
          method: row.method,
          attemptId: row.attemptId,
          amountMinor: row.amountMinor.toString(),
          currency: row.currency,
          reasonCode: row.reasonCode,
          proposedBy: row.proposedBy,
          ...extra,
        },
      },
      tx,
    );
  }
}

function parseAllocation(a: AllocationInput): RefundAllocation {
  const n = (v: string): bigint => {
    if (!/^[0-9]{1,16}$/.test(v)) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.');
    }
    return BigInt(v);
  };
  return {
    merchantPayableReversalMinor: n(a.merchantPayableReversalMinor),
    commissionReversalMinor: n(a.commissionReversalMinor),
    deliveryFeeReversalMinor: n(a.deliveryFeeReversalMinor),
    platformDiscountReversalMinor: n(a.platformDiscountReversalMinor),
    platformAbsorbedMinor: n(a.platformAbsorbedMinor),
  };
}
