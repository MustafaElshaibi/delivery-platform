import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { IdempotencyService } from '../../../platform/idempotency/idempotency.service.js';
import { hashRequest } from '../../../platform/idempotency/request-hash.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { FileQueries } from '../../files/files.public.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import { LedgerService } from '../../ledger/ledger.public.js';
import {
  CASH_OVERPAYMENT_REASON,
  ITEM_CLAIM_REASON,
  openOverpaymentMinor,
  payableFor,
  type DisbursementChannel,
  type DisbursementStatus,
} from '../domain/cash-refunds.js';
import type { RefundStatus } from '../domain/refunds.js';
import { CASH_KINDS } from './cash-postings.service.js';
import { type LockedOrder, OrderPaymentRegistry } from './order-payment.port.js';
import { recordTransition } from './payment-records.js';
import { type ClaimSplit, RefundPostingsService } from './refund-postings.service.js';
import { refundLimitExceeded } from './refunds.service.js';
import {
  CAPPED_PAGE_SIZE,
  Paged,
  pageOfRows,
  unknownCursor,
} from '../../../platform/http/paging.js';

type Payment = NonNullable<Awaited<ReturnType<TransactionClient['payment']['findUnique']>>>;
type Refund = NonNullable<Awaited<ReturnType<TransactionClient['refund']['findUnique']>>>;
type Disbursement = NonNullable<
  Awaited<ReturnType<TransactionClient['refundDisbursement']['findUnique']>>
>;
type Actor = { principal: Principal; ctx: RequestContext };

export interface CashChain {
  order: LockedOrder;
  payment: Payment;
}

/** The failed cash refund a retry continues. */
export interface Superseded {
  id: string;
  rootRefundId: string;
  /** Set when the chain's liability is a claim's (T-PAYMENT-009). */
  itemClaimId: string | null;
}

/** What a claim needs to know about an order's cash (T-PAYMENT-009). */
export interface ClaimPaymentFacts {
  status: string;
  currency: string;
  /** Who collected the cash, and whose it is (D-012); null before collection. */
  courierId: string | null;
  ownCourier: boolean;
  /** What claims may still give back on this order. */
  roomMinor: bigint;
}

export type ClaimRefundState = 'WAITING' | 'PAID' | 'FAILED';

export interface DisbursementView {
  id: string;
  refundId: string;
  channel: DisbursementChannel;
  status: DisbursementStatus;
  currency: string;
  amountMinor: string;
  paidMinor: string;
  roundingMinor: string;
  evidenceFileId: string;
  recordedBy: string;
  recordedAt: Date;
  confirmedBy: string | null;
  confirmedAt: Date | null;
  rejectedBy: string | null;
  rejectedAt: Date | null;
  rejectionReason: string | null;
  version: number;
}

export interface CashRefundView {
  refundId: string;
  orderId: string;
  marketId: string;
  currency: string;
  amountMinor: string;
  /** What a handover would give the customer now (rounded up, D-043); a transfer is exact. */
  cashHandoverMinor: string;
  status: RefundStatus;
  supersedesRefundId: string | null;
  createdAt: Date;
  disbursement: DisbursementView | null;
}

const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const refundNotFound = () =>
  new DomainError('NOT_FOUND', 'REFUND_NOT_FOUND', 'This cash refund does not exist.');
const disbursementNotFound = () =>
  new DomainError('NOT_FOUND', 'DISBURSEMENT_NOT_FOUND', 'This disbursement does not exist.');
const d031 = () =>
  conflict(
    'CASH_REFUND_FOR_FAILED_PROVIDER_REFUND_NOT_APPROVED',
    'Repaying a failed card refund in cash or by bank transfer is not approved yet (D-031).',
  );

export function disbursementView(d: Disbursement): DisbursementView {
  return {
    id: d.id,
    refundId: d.refundId,
    channel: d.channel as DisbursementChannel,
    status: d.status as DisbursementStatus,
    currency: d.currency,
    amountMinor: d.amountMinor.toString(),
    paidMinor: d.paidMinor.toString(),
    roundingMinor: d.roundingMinor.toString(),
    evidenceFileId: d.evidenceFileId,
    recordedBy: d.recordedBy,
    recordedAt: d.recordedAt,
    confirmedBy: d.confirmedBy,
    confirmedAt: d.confirmedAt,
    rejectedBy: d.rejectedBy,
    rejectedAt: d.rejectedAt,
    rejectionReason: d.rejectionReason,
    version: d.version,
  };
}

/**
 * Cash refunds (ADR-0036 §6.4, T-PAYMENT-004 S7; D-012, D-043). The `refunds` row (method CASH) is
 * the liability, created by an approved four-eyes proposal; `refund_disbursements` says how it was
 * paid back, recorded by one person and confirmed by another. Only a confirmation makes the refund
 * SUCCEEDED, posting the disbursement in the same transaction. Lock order: order → payment →
 * refund → disbursement. No provider is ever involved. The database enforces the same limits,
 * four eyes and state changes (triggers and CHECKs).
 */
@Injectable()
export class CashRefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly idempotency: IdempotencyService,
    private readonly orders: OrderPaymentRegistry,
    private readonly ledger: LedgerService,
    private readonly postings: RefundPostingsService,
    private readonly files: FileQueries,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
  ) {}

  // ── liability (called by the refund proposals, under their own transaction) ───

  /** order → the order's cash payment, with fresh reads. */
  async lockCashChain(tx: TransactionClient, orderId: string): Promise<CashChain> {
    const found = await tx.payment.findFirst({
      where: { orderId, method: 'CASH' },
      select: { id: true },
    });
    if (!found) {
      // An online order's failed refund is the other thing someone may try to pay in cash.
      const failed = await tx.refund.count({
        where: { orderId, method: 'PROVIDER', status: 'FAILED' },
      });
      if (failed > 0) throw d031();
      throw new DomainError('NOT_FOUND', 'PAYMENT_NOT_FOUND', 'This order has no cash payment.');
    }
    const order = await this.orders.get().lockOrder(tx, orderId);
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${found.id}::uuid FOR UPDATE`;
    return { order, payment: await tx.payment.findUniqueOrThrow({ where: { id: found.id } }) };
  }

  /**
   * Whether `amountMinor` may be owed back on this cash payment now. Call under the chain locks,
   * both when proposing and when approving.
   */
  async assertRefundable(
    tx: TransactionClient,
    payment: Payment,
    input: { amountMinor: bigint; supersedesRefundId?: string | null; exceptRequestId?: string },
  ): Promise<{ supersedes?: Superseded }> {
    if (input.amountMinor <= 0n) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.');
    }
    let supersedes: Superseded | undefined;
    if (input.supersedesRefundId) {
      const prev = await tx.refund.findUnique({ where: { id: input.supersedesRefundId } });
      if (prev?.method === 'PROVIDER') throw d031();
      if (!prev || prev.paymentId !== payment.id || prev.status !== 'FAILED') {
        throw conflict('REFUND_NOT_SUPERSEDABLE', 'Only a failed cash refund can be retried.');
      }
      if (prev.amountMinor !== input.amountMinor) {
        throw conflict(
          'REFUND_NOT_SUPERSEDABLE',
          "A retry must repeat the failed refund's amount.",
        );
      }
      const successor = await tx.refund.count({ where: { supersedesRefundId: prev.id } });
      const pending = await tx.refundRequest.count({
        where: {
          supersedesRefundId: prev.id,
          status: { in: ['PROPOSED', 'APPROVED'] },
          ...(input.exceptRequestId ? { id: { not: input.exceptRequestId } } : {}),
        },
      });
      if (successor > 0 || pending > 0) {
        throw conflict('REFUND_NOT_SUPERSEDABLE', 'This failed refund already has a retry.');
      }
      const claim =
        prev.liability === 'ITEM_CLAIM'
          ? await tx.refundRequest.findUniqueOrThrow({ where: { id: prev.refundRequestId! } })
          : null;
      supersedes = {
        id: prev.id,
        rootRefundId: prev.rootRefundId,
        itemClaimId: claim?.itemClaimId ?? null,
      };
      // A claim's money is the platform's own debt to the customer: nothing to have held.
      if (claim) return { supersedes };
    }
    await this.assertOverpaymentHeld(tx, payment);
    if (!supersedes && input.amountMinor > (await this.openCashOverpayment(tx, payment))) {
      throw refundLimitExceeded();
    }
    return supersedes ? { supersedes } : {};
  }

  /**
   * The largest amount a new (not retrying) cash proposal would accept now, by the proposal's own
   * checks; zero when it would refuse any.
   */
  async refundableCashMinor(tx: TransactionClient, payment: Payment): Promise<bigint> {
    try {
      await this.assertOverpaymentHeld(tx, payment);
    } catch (error) {
      if (error instanceof DomainError) return 0n;
      throw error;
    }
    return this.openCashOverpayment(tx, payment);
  }

  /** The platform holds a kept overpayment of this payment, in the books and handed in. */
  private async assertOverpaymentHeld(tx: TransactionClient, payment: Payment): Promise<void> {
    // A merchant courier's cash never reached the platform: the platform cannot give it back.
    if (payment.cashCustody === 'MERCHANT') {
      throw conflict(
        'CASH_HELD_BY_MERCHANT',
        "The merchant's courier holds this cash; the merchant settles it with the customer.",
      );
    }
    if (payment.status !== 'COLLECTED' || payment.collectionOutcome !== 'OVER') {
      throw conflict(
        'CASH_REFUND_NOT_ALLOWED',
        'Only an overpayment the courier kept can be refunded in cash.',
      );
    }
    // The overpayment reaches suspense only when the delivery posting was written.
    if (!(await this.ledger.hasPosting(CASH_KINDS.delivered, 'payment', payment.id, tx))) {
      throw conflict(
        'CASH_OVERPAYMENT_NOT_IN_BOOKS',
        'This overpayment is not in the books yet, so it cannot be refunded through them.',
      );
    }
    if (!(await this.handedIn(tx, payment))) {
      throw conflict(
        'CASH_OVERPAYMENT_NOT_HANDED_IN',
        'The courier has not handed this cash in yet.',
      );
    }
  }

  /** What of the overpayment has no refund yet. */
  private async openCashOverpayment(tx: TransactionClient, payment: Payment): Promise<bigint> {
    const [booked] = await tx.$queryRaw<{ total: bigint }[]>`
      SELECT COALESCE(SUM(amount_minor), 0)::bigint AS total FROM refunds
       WHERE payment_id = ${payment.id}::uuid AND liability = 'CASH_OVERPAYMENT'
         AND root_refund_id = id`;
    return openOverpaymentMinor(
      payment.collectedMinor ?? 0n,
      payment.expectedMinor,
      booked?.total ?? 0n,
    );
  }

  /**
   * Whether the courier's handovers cover this collection, oldest cash first (the same
   * first-in-first-out reading as the reconciliation's "oldest held" date).
   */
  private async handedIn(tx: TransactionClient, payment: Payment): Promise<boolean> {
    const rows = await tx.$queryRaw<{ covered: boolean }[]>`
      SELECT COALESCE((SELECT SUM(h.amount_minor) FROM courier_cash_handovers h
                        WHERE h.courier_id = p.collected_by AND h.market_id = p.market_id), 0)
             >= (SELECT SUM(e.collected_minor) FROM payments e
                  WHERE e.collected_by = p.collected_by AND e.market_id = p.market_id
                    AND e.method = 'CASH' AND e.status = 'COLLECTED'
                    AND e.cash_custody = 'PLATFORM'
                    AND (e.collected_at, e.id) <= (p.collected_at, p.id)) AS covered
        FROM payments p WHERE p.id = ${payment.id}::uuid`;
    return rows[0]?.covered === true;
  }

  /**
   * The liability (R1) of an approved cash proposal, in its transaction. A retry of a failed cash
   * refund posts nothing: the chain already has its liability (§2.3). No provider event is queued.
   */
  async createRefund(
    tx: TransactionClient,
    chain: CashChain,
    input: {
      amountMinor: bigint;
      refundRequestId: string;
      supersedes?: Superseded;
      actorId: string;
      requestId: string | null;
    },
  ): Promise<string> {
    return this.insertRefund(tx, chain, {
      ...input,
      itemClaim: Boolean(input.supersedes?.itemClaimId),
    });
  }

  private async insertRefund(
    tx: TransactionClient,
    chain: CashChain,
    input: {
      amountMinor: bigint;
      refundRequestId: string;
      supersedes?: Superseded;
      itemClaim: boolean;
      actorId: string;
      requestId: string | null;
    },
  ): Promise<string> {
    const { order, payment } = chain;
    const reason = input.itemClaim ? ITEM_CLAIM_REASON : CASH_OVERPAYMENT_REASON;
    const liability = input.itemClaim ? 'ITEM_CLAIM' : 'CASH_OVERPAYMENT';
    const [row] = await tx.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
    const id = row!.id;
    try {
      await tx.$executeRaw`
        INSERT INTO refunds
          (id, payment_id, order_id, market_id, currency, method, amount_minor, origin, reason_code,
           refund_request_id, idempotency_key, supersedes_refund_id, root_refund_id, liability,
           updated_at)
        VALUES
          (${id}::uuid, ${payment.id}::uuid, ${payment.orderId}::uuid, ${payment.marketId}::uuid,
           ${payment.currency}, 'CASH', ${input.amountMinor}::bigint, 'MANUAL',
           ${reason}, ${input.refundRequestId}::uuid, ${`refund:${id}`},
           ${input.supersedes?.id ?? null}::uuid, ${input.supersedes?.rootRefundId ?? id}::uuid,
           ${liability}, now())`;
    } catch (error) {
      const text =
        error instanceof Error ? `${error.message} ${JSON.stringify(error)}` : String(error);
      if (
        /refunds_cash_overpayment_limit|refunds_item_claim_limit|payments_refund_counters_check/.test(
          text,
        )
      ) {
        throw refundLimitExceeded();
      }
      throw error;
    }
    await recordTransition(tx, {
      subjectType: 'REFUND',
      subjectId: id,
      paymentId: payment.id,
      from: null,
      to: 'REQUESTED',
      actor: { type: 'USER', id: input.actorId },
      source: 'ADMIN',
      reasonCode: reason,
      requestId: input.requestId,
    });
    // A claim's liability is posted by its own rule, by the caller (`createClaimRefund`).
    if (!input.supersedes && !input.itemClaim) {
      await this.postings.cashLiability(tx, {
        rootRefundId: id,
        marketId: payment.marketId,
        currency: payment.currency,
        orderId: payment.orderId,
        paymentId: payment.id,
        customerId: order.customerId,
        amountMinor: input.amountMinor,
      });
    }
    return id;
  }

  // ── claims (T-PAYMENT-009) ────────────────────────────────────────────────

  /**
   * What claims of this order may still give back: never more than was paid for the order, less
   * what earlier claims were already granted. Zero unless the cash was collected.
   */
  async claimRoom(tx: TransactionClient, payment: Payment): Promise<bigint> {
    if (payment.status !== 'COLLECTED') return 0n;
    const collected = payment.collectedMinor ?? 0n;
    const paid = collected < payment.expectedMinor ? collected : payment.expectedMinor;
    const [booked] = await tx.$queryRaw<{ total: bigint }[]>`
      SELECT COALESCE(SUM(amount_minor), 0)::bigint AS total FROM refunds
       WHERE payment_id = ${payment.id}::uuid AND liability = 'ITEM_CLAIM' AND root_refund_id = id`;
    const left = paid - (booked?.total ?? 0n);
    return left > 0n ? left : 0n;
  }

  async claimPayment(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<ClaimPaymentFacts | null> {
    const payment = await db.payment.findFirst({ where: { orderId, method: 'CASH' } });
    return payment
      ? {
          status: payment.status,
          currency: payment.currency,
          courierId: payment.collectedBy,
          ownCourier: payment.cashCustody === 'MERCHANT',
          roomMinor: await this.claimRoom(db, payment),
        }
      : null;
  }

  /** Where each claim refund stands, by the refund first created (retries share its chain). */
  async claimRefundStates(
    refundIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, ClaimRefundState>> {
    const rows = await db.refund.findMany({
      where: { rootRefundId: { in: [...refundIds] } },
      select: { rootRefundId: true, status: true },
    });
    const states = new Map<string, ClaimRefundState>();
    for (const row of rows) {
      const current = states.get(row.rootRefundId!);
      if (row.status === 'SUCCEEDED') states.set(row.rootRefundId!, 'PAID');
      else if (current === 'PAID') continue;
      else if (row.status !== 'FAILED') states.set(row.rootRefundId!, 'WAITING');
      else if (!current) states.set(row.rootRefundId!, 'FAILED');
    }
    return states;
  }

  /**
   * The refund of an approved claim, in the decision's transaction (order → payment already
   * locked): the proposal pair of a cash refund (the same two people as the claim's decision),
   * the refund and its liability. The claim's decision row must already be APPROVED: the database
   * checks it. Paying it back is the ordinary two-person disbursement.
   */
  async createClaimRefund(
    tx: TransactionClient,
    chain: CashChain,
    input: {
      claimId: string;
      amountMinor: bigint;
      split: ClaimSplit;
      note: string;
      proposerId: string;
      approverId: string;
      requestId: string | null;
    },
  ): Promise<string> {
    const { order, payment } = chain;
    if (input.amountMinor <= 0n || input.amountMinor > (await this.claimRoom(tx, payment))) {
      throw refundLimitExceeded();
    }
    // The commission being given back must be in the books first.
    if (!(await this.ledger.hasPosting(CASH_KINDS.delivered, 'payment', payment.id, tx))) {
      throw conflict(
        'CASH_DELIVERY_NOT_IN_BOOKS',
        'This delivery is not in the books yet, so its money cannot be given back through them.',
      );
    }
    const request = await tx.refundRequest.create({
      data: {
        paymentId: payment.id,
        method: 'CASH',
        orderId: payment.orderId,
        marketId: payment.marketId,
        currency: payment.currency,
        amountMinor: input.amountMinor,
        reasonCode: ITEM_CLAIM_REASON,
        itemClaimId: input.claimId,
        note: input.note,
        proposedBy: input.proposerId,
      },
    });
    const refundId = await this.insertRefund(tx, chain, {
      amountMinor: input.amountMinor,
      refundRequestId: request.id,
      itemClaim: true,
      actorId: input.approverId,
      requestId: input.requestId,
    });
    await tx.refundRequest.update({
      where: { id: request.id },
      data: {
        status: 'APPROVED',
        decidedBy: input.approverId,
        decidedAt: order.now,
        refundId,
        version: { increment: 1 },
      },
    });
    await this.postings.claimLiability(tx, {
      rootRefundId: refundId,
      marketId: payment.marketId,
      currency: payment.currency,
      orderId: payment.orderId,
      paymentId: payment.id,
      customerId: order.customerId,
      merchantId: order.merchantId,
      claimId: input.claimId,
      split: input.split,
    });
    return refundId;
  }

  // ── reads ───────────────────────────────────────────────────────────────────

  /** Newest refund first; `cursor` is the last refund of the previous page. */
  async list(filter: {
    marketId?: string;
    status?: RefundStatus;
    orderId?: string;
    cursor?: string;
    limit?: number;
  }): Promise<Paged<CashRefundView>> {
    const { marketId, status, orderId, cursor, limit = CAPPED_PAGE_SIZE } = filter;
    const after = cursor
      ? await this.prisma.refund.findFirst({
          where: { id: cursor, method: 'CASH' },
          select: { id: true, createdAt: true },
        })
      : null;
    if (cursor && !after) throw unknownCursor();
    const rows = await this.prisma.refund.findMany({
      where: {
        method: 'CASH',
        ...(marketId ? { marketId } : {}),
        ...(status ? { status } : {}),
        ...(orderId ? { orderId } : {}),
        ...(after
          ? {
              OR: [
                { createdAt: { lt: after.createdAt } },
                { createdAt: after.createdAt, id: { lt: after.id } },
              ],
            }
          : {}),
      },
      include: { disbursement: true },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit + 1,
    });
    const increments = await this.increments(rows.map((r) => r.marketId));
    return pageOfRows(rows, limit, (r) =>
      this.view(r, r.disbursement, increments.get(r.marketId)!),
    );
  }

  private async increments(marketIds: string[]): Promise<Map<string, bigint>> {
    const markets = await this.prisma.market.findMany({
      where: { id: { in: [...new Set(marketIds)] } },
      select: { id: true, cashRoundingMinor: true },
    });
    return new Map(markets.map((m) => [m.id, m.cashRoundingMinor]));
  }

  private view(r: Refund, d: Disbursement | null, incrementMinor: bigint): CashRefundView {
    return {
      refundId: r.id,
      orderId: r.orderId,
      marketId: r.marketId,
      currency: r.currency,
      amountMinor: r.amountMinor.toString(),
      cashHandoverMinor: payableFor(
        'CASH_HANDOVER',
        r.amountMinor,
        incrementMinor,
      ).paidMinor.toString(),
      status: r.status,
      supersedesRefundId: r.supersedesRefundId,
      createdAt: r.createdAt,
      disbursement: d ? disbursementView(d) : null,
    };
  }

  /** A short-lived link to a disbursement's evidence, for whoever checks it. Audited. */
  async evidence(id: string, actor: Actor): Promise<{ url: string; expiresAt: Date }> {
    const d = await this.prisma.refundDisbursement.findUnique({ where: { id } });
    if (!d) throw disbursementNotFound();
    const link = await this.files.privateDownload('REFUND_EVIDENCE', d.evidenceFileId);
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.principal.userId,
      action: 'file.viewed',
      resourceType: 'stored_file',
      resourceId: d.evidenceFileId,
      requestId: actor.ctx.requestId ?? null,
      metadata: { purpose: 'REFUND_EVIDENCE', disbursementId: d.id },
    });
    return link;
  }

  // ── disbursement ────────────────────────────────────────────────────────────

  record(
    refundId: string,
    input: { channel: DisbursementChannel; evidenceFileId: string },
    key: string,
    actor: Actor,
  ): Promise<DisbursementView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refunds/${refundId}/disbursement`,
      key,
      input,
      201,
      (tx) => this.recordInTx(tx, refundId, input, actor),
    );
  }

  confirm(
    id: string,
    input: { expectedVersion: number },
    key: string,
    actor: Actor,
  ): Promise<DisbursementView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refund-disbursements/${id}/confirm`,
      key,
      input,
      200,
      (tx) => this.confirmInTx(tx, id, input, actor),
    );
  }

  reject(
    id: string,
    input: { expectedVersion: number; reason: string },
    key: string,
    actor: Actor,
  ): Promise<DisbursementView> {
    return this.once(
      actor,
      `POST /api/v1/admin/refund-disbursements/${id}/reject`,
      key,
      input,
      200,
      (tx) => this.rejectInTx(tx, id, input, actor),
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
      { scope: `user:${actor.principal.userId}`, operation, key, requestHash: hashRequest(body) },
      async (tx) => ({ status, body: await work(tx) }),
    );
    return result.body;
  }

  /** order → payment → refund. */
  private async lockRefund(
    tx: TransactionClient,
    refundId: string,
  ): Promise<CashChain & { refund: Refund }> {
    const first = await tx.refund.findUnique({ where: { id: refundId } });
    if (!first || first.method !== 'CASH') throw refundNotFound();
    const chain = await this.lockCashChain(tx, first.orderId);
    await tx.$queryRaw`SELECT id FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
    return { ...chain, refund: await tx.refund.findUniqueOrThrow({ where: { id: refundId } }) };
  }

  private async recordInTx(
    tx: TransactionClient,
    refundId: string,
    input: { channel: DisbursementChannel; evidenceFileId: string },
    actor: Actor,
  ): Promise<DisbursementView> {
    const { order, payment, refund } = await this.lockRefund(tx, refundId);
    if (await tx.refundDisbursement.findUnique({ where: { refundId } })) {
      throw conflict('DISBURSEMENT_EXISTS', 'This refund already has a disbursement.');
    }
    if (refund.status !== 'REQUESTED') {
      throw conflict('REFUND_STATE_CONFLICT', 'This refund is not waiting to be paid.');
    }
    // One receipt never backs two payments (also a unique index).
    if (
      (await tx.refundDisbursement.findUnique({
        where: { evidenceFileId: input.evidenceFileId },
      })) ||
      !(await this.files.isAttachable(
        'REFUND_EVIDENCE',
        input.evidenceFileId,
        actor.principal.userId,
      ))
    ) {
      throw new DomainError(
        'RULE_VIOLATION',
        'EVIDENCE_NOT_ATTACHABLE',
        'Attach a finished evidence file that you uploaded.',
        [{ field: 'evidenceFileId', issue: 'a READY REFUND_EVIDENCE upload of yours' }],
      );
    }
    const market = await tx.market.findUniqueOrThrow({ where: { id: refund.marketId } });
    const payable = payableFor(input.channel, refund.amountMinor, market.cashRoundingMinor);
    const row = await tx.refundDisbursement.create({
      data: {
        refundId,
        marketId: refund.marketId,
        currency: refund.currency,
        channel: input.channel,
        amountMinor: refund.amountMinor,
        paidMinor: payable.paidMinor,
        roundingMinor: payable.roundingMinor,
        incrementMinor: payable.incrementMinor,
        evidenceFileId: input.evidenceFileId,
        recordedBy: actor.principal.userId,
      },
    });
    await this.moveRefund(tx, refund, 'PROCESSING', actor, 'DISBURSEMENT_RECORDED', {
      processingStartedAt: order.now,
    });
    await this.auditDisbursement(tx, 'recorded', row, payment.orderId, actor);
    return disbursementView(row);
  }

  private async lockDisbursement(tx: TransactionClient, id: string, expectedVersion: number) {
    const first = await tx.refundDisbursement.findUnique({ where: { id } });
    if (!first) throw disbursementNotFound();
    const chain = await this.lockRefund(tx, first.refundId);
    await tx.$queryRaw`SELECT id FROM refund_disbursements WHERE id = ${id}::uuid FOR UPDATE`;
    const row = await tx.refundDisbursement.findUniqueOrThrow({ where: { id } });
    if (row.status !== 'RECORDED') {
      throw conflict('DISBURSEMENT_NOT_OPEN', 'This disbursement was already decided.');
    }
    if (row.version !== expectedVersion) {
      throw conflict('VERSION_CONFLICT', 'The disbursement changed. Reload and try again.');
    }
    return { ...chain, row };
  }

  private assertOtherPerson(row: Disbursement, actor: Actor): void {
    if (row.recordedBy === actor.principal.userId) {
      throw new DomainError(
        'FORBIDDEN',
        'FOUR_EYES_REQUIRED',
        'A different person must decide what you recorded.',
      );
    }
  }

  private async confirmInTx(
    tx: TransactionClient,
    id: string,
    input: { expectedVersion: number },
    actor: Actor,
  ): Promise<DisbursementView> {
    const { order, payment, refund, row } = await this.lockDisbursement(
      tx,
      id,
      input.expectedVersion,
    );
    this.assertOtherPerson(row, actor);
    const updated = await tx.refundDisbursement.update({
      where: { id },
      data: {
        status: 'CONFIRMED',
        confirmedBy: actor.principal.userId,
        confirmedAt: order.now,
        version: { increment: 1 },
      },
    });
    await this.moveRefund(tx, refund, 'SUCCEEDED', actor, 'DISBURSEMENT_CONFIRMED', {
      settledAt: order.now,
    });
    await this.postings.cashDisbursed(tx, {
      refundId: refund.id,
      marketId: refund.marketId,
      currency: refund.currency,
      orderId: payment.orderId,
      paymentId: payment.id,
      customerId: order.customerId,
      amountMinor: refund.amountMinor,
      channel: updated.channel as DisbursementChannel,
      roundingMinor: updated.roundingMinor,
    });
    await this.outbox.append(tx, {
      eventType: 'refund.succeeded',
      aggregateType: 'refund',
      aggregateId: refund.id,
      payload: { refundId: refund.id, orderId: payment.orderId, paymentId: payment.id },
    });
    await this.auditDisbursement(tx, 'confirmed', updated, payment.orderId, actor);
    return disbursementView(updated);
  }

  /**
   * The money did not reach the customer (§2.3 R4): the refund FAILED and releases its reserve;
   * the liability stays in refunds_payable until a new proposal supersedes it.
   */
  private async rejectInTx(
    tx: TransactionClient,
    id: string,
    input: { expectedVersion: number; reason: string },
    actor: Actor,
  ): Promise<DisbursementView> {
    const { order, payment, refund, row } = await this.lockDisbursement(
      tx,
      id,
      input.expectedVersion,
    );
    this.assertOtherPerson(row, actor);
    const reason = input.reason.trim();
    if (reason.length < 3) {
      throw new DomainError('INVALID_INPUT', 'NOTE_REQUIRED', 'Say why it is rejected.');
    }
    const updated = await tx.refundDisbursement.update({
      where: { id },
      data: {
        status: 'REJECTED',
        rejectedBy: actor.principal.userId,
        rejectedAt: order.now,
        rejectionReason: reason,
        version: { increment: 1 },
      },
    });
    await this.moveRefund(tx, refund, 'FAILED', actor, 'DISBURSEMENT_REJECTED', {
      failureCode: 'DISBURSEMENT_REJECTED',
    });
    await this.outbox.append(tx, {
      eventType: 'refund.failed',
      aggregateType: 'refund',
      aggregateId: refund.id,
      payload: { refundId: refund.id, orderId: payment.orderId, paymentId: payment.id },
    });
    await this.auditDisbursement(tx, 'rejected', updated, payment.orderId, actor);
    return disbursementView(updated);
  }

  private async moveRefund(
    tx: TransactionClient,
    refund: Refund,
    to: RefundStatus,
    actor: Actor,
    reasonCode: string,
    data: { processingStartedAt?: Date; settledAt?: Date; failureCode?: string },
  ): Promise<void> {
    const moved = await tx.refund.updateMany({
      where: { id: refund.id, status: refund.status, version: refund.version },
      data: { status: to, version: { increment: 1 }, ...data },
    });
    if (moved.count !== 1) {
      throw conflict('REFUND_STATE_CONFLICT', 'The refund changed at the same time. Try again.');
    }
    await recordTransition(tx, {
      subjectType: 'REFUND',
      subjectId: refund.id,
      paymentId: refund.paymentId,
      from: refund.status,
      to,
      actor: { type: 'USER', id: actor.principal.userId },
      source: 'ADMIN',
      reasonCode,
      requestId: actor.ctx.requestId ?? null,
    });
  }

  private async auditDisbursement(
    tx: TransactionClient,
    action: 'recorded' | 'confirmed' | 'rejected',
    row: Disbursement,
    orderId: string,
    actor: Actor,
  ): Promise<void> {
    await this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action: `payments.refund_disbursement_${action}`,
        resourceType: 'refund_disbursement',
        resourceId: row.id,
        requestId: actor.ctx.requestId ?? null,
        metadata: {
          orderId,
          refundId: row.refundId,
          channel: row.channel,
          amountMinor: row.amountMinor.toString(),
          paidMinor: row.paidMinor.toString(),
          currency: row.currency,
          evidenceFileId: row.evidenceFileId,
          recordedBy: row.recordedBy,
        },
      },
      tx,
    );
  }
}
