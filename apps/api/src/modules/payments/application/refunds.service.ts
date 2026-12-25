import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { errorClass } from '../domain/webhook-event.js';
import {
  automaticReasonForClose,
  decideRefundObservation,
  REFUND_REQUESTED_EVENT,
  refundableMinor,
  type AutomaticReason,
  type ManualReason,
  type RefundAllocation,
  type RefundLiability,
  type RefundObservationKind,
  type RefundStatus,
} from '../domain/refunds.js';
import { type LockedOrder, OrderPaymentRegistry } from './order-payment.port.js';
import {
  openCase,
  recordTransition,
  resolveCases,
  type TransitionSource,
} from './payment-records.js';
import { ProviderFeeService } from './provider-fee.service.js';
import { RefundPostingsService } from './refund-postings.service.js';

type Attempt = NonNullable<Awaited<ReturnType<TransactionClient['paymentAttempt']['findUnique']>>>;
type Payment = NonNullable<Awaited<ReturnType<TransactionClient['payment']['findUnique']>>>;
export type RefundRow = NonNullable<Awaited<ReturnType<TransactionClient['refund']['findUnique']>>>;

/** What a provider (response, status read or webhook) said about one refund. */
export interface RefundObservation {
  kind: RefundObservationKind;
  source: TransitionSource;
  providerEventId?: string | null;
  providerRefundRef?: string;
  amountMinor?: bigint;
  currency?: string;
  livemode?: boolean;
  failureCode?: string;
  /** Only for the four-eyes "not found" resolution (§7.4): who decided, and why. */
  decidedBy?: { userId: string; reasonCode: string };
}

export interface RefundApplyResult {
  outcome: 'APPLIED' | 'DUPLICATE' | 'STALE' | 'ANOMALY';
  status: RefundStatus;
}

export interface LockedChain {
  order: LockedOrder;
  payment: Payment;
  attempt: Attempt;
}

const conflict = (code: string, message: string) => new DomainError('CONFLICT', code, message);
const minBigint = (a: bigint, b: bigint) => (a < b ? a : b);
export const refundLimitExceeded = () =>
  conflict('REFUND_LIMIT_EXCEEDED', 'This refund would exceed the amount that was paid.');

/** Maps the database's own refusal of an over-limit refund (and nothing else) to a clean 409. */
function mapRefundDbError(error: unknown): never {
  const text = error instanceof Error ? `${error.message} ${JSON.stringify(error)}` : String(error);
  if (/payment_attempts_counters_check|payments_refund_counters_check/.test(text)) {
    throw refundLimitExceeded();
  }
  throw error;
}

/**
 * Refunds (ADR-0036 §6, T-PAYMENT-004): creation of automatic refunds in their cause's
 * transaction, the one function that applies provider evidence about a refund, and the chain locks.
 * Lock order everywhere: order → payment → attempt → refund (§12a 3: the attempt is locked BEFORE
 * a refund is inserted, so the counters trigger never takes that lock first). A provider is never
 * called here.
 */
@Injectable()
export class RefundsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly orders: OrderPaymentRegistry,
    private readonly postings: RefundPostingsService,
    private readonly fees: ProviderFeeService,
    private readonly outbox: OutboxWriter,
  ) {}

  // ── locks ───────────────────────────────────────────────────────────────────

  /** order → payment → attempt, with fresh reads. */
  async lockChainForAttempt(tx: TransactionClient, attemptId: string): Promise<LockedChain> {
    const first = await tx.paymentAttempt.findUnique({
      where: { id: attemptId },
      select: { orderId: true, paymentId: true },
    });
    if (!first) {
      throw new DomainError('NOT_FOUND', 'PAYMENT_ATTEMPT_NOT_FOUND', 'Payment attempt not found.');
    }
    const order = await this.orders.get().lockOrder(tx, first.orderId);
    await tx.$queryRaw`SELECT id FROM payments WHERE id = ${first.paymentId}::uuid FOR UPDATE`;
    await tx.$queryRaw`SELECT id FROM payment_attempts WHERE id = ${attemptId}::uuid FOR UPDATE`;
    return {
      order,
      payment: await tx.payment.findUniqueOrThrow({ where: { id: first.paymentId } }),
      attempt: await tx.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } }),
    };
  }

  /** order → payment → attempt → refund. */
  async lockChainForRefund(
    tx: TransactionClient,
    refundId: string,
  ): Promise<LockedChain & { refund: RefundRow }> {
    const first = await tx.refund.findUnique({ where: { id: refundId } });
    if (!first?.attemptId) {
      throw new DomainError('NOT_FOUND', 'REFUND_NOT_FOUND', 'Refund not found.');
    }
    const chain = await this.lockChainForAttempt(tx, first.attemptId);
    await tx.$queryRaw`SELECT id FROM refunds WHERE id = ${refundId}::uuid FOR UPDATE`;
    return { ...chain, refund: await tx.refund.findUniqueOrThrow({ where: { id: refundId } }) };
  }

  /**
   * An unresolved review case on ANY refund of this attempt (a late success after FAILED, an
   * ambiguous result): the released headroom may already have been paid out, so no further money
   * is sent on this attempt until a person resolves it. Call under the attempt lock.
   */
  async hasOpenReviewCase(tx: TransactionClient, attemptId: string): Promise<boolean> {
    const rows = await tx.$queryRaw<{ n: number }[]>`
      SELECT 1 AS n FROM payment_reconciliation_cases c
       WHERE c.subject_type = 'REFUND' AND c.status <> 'RESOLVED'
         AND c.kind IN ('STATE_CONFLICT', 'REFUND_UNKNOWN', 'REFUND_FAILED_AFTER_SUCCESS')
         AND c.subject_id IN (SELECT id FROM refunds WHERE attempt_id = ${attemptId}::uuid)
       LIMIT 1`;
    return rows.length > 0;
  }

  // ── creation ────────────────────────────────────────────────────────────────

  /**
   * Inserts one refund (R1) in the caller's transaction, which already holds order, payment and
   * attempt locks: the counters trigger reserves the money (the DB refuses an over-limit refund),
   * the liability is posted once per chain, and `refund.requested` is queued. An automatic refund
   * whose `triggerKey` exists is a no-op that returns the existing row (`created: false`).
   */
  async createRefund(
    tx: TransactionClient,
    chain: LockedChain,
    input: {
      amountMinor: bigint;
      origin: 'AUTOMATIC' | 'MANUAL';
      reasonCode: AutomaticReason | ManualReason;
      liability: RefundLiability;
      triggerKey?: string;
      refundRequestId?: string;
      supersedes?: { id: string; rootRefundId: string };
      allocation?: RefundAllocation;
      actor: { type: 'USER' | 'SYSTEM'; id?: string | null };
      source: TransitionSource;
      requestId?: string | null;
    },
  ): Promise<{ refundId: string; created: boolean }> {
    const { order, payment, attempt } = chain;
    if (input.amountMinor <= 0n) {
      throw new DomainError('INVALID_INPUT', 'INVALID_AMOUNT', 'The amount is not valid.');
    }
    const idRows = await tx.$queryRaw<{ id: string }[]>`SELECT uuidv7()::text AS id`;
    const id = idRows[0]!.id;
    const root = input.supersedes?.rootRefundId ?? id;
    let inserted: { id: string }[];
    try {
      inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO refunds
          (id, payment_id, order_id, market_id, currency, attempt_id, method, amount_minor, origin,
           reason_code, trigger_key, refund_request_id, idempotency_key, provider_config_id,
           supersedes_refund_id, root_refund_id, liability, updated_at)
        VALUES
          (${id}::uuid, ${payment.id}::uuid, ${payment.orderId}::uuid, ${payment.marketId}::uuid,
           ${attempt.currency}, ${attempt.id}::uuid, 'PROVIDER', ${input.amountMinor}::bigint,
           ${input.origin}, ${input.reasonCode}, ${input.triggerKey ?? null},
           ${input.refundRequestId ?? null}::uuid, ${`refund:${id}`}, ${attempt.providerConfigId}::uuid,
           ${input.supersedes?.id ?? null}::uuid, ${root}::uuid, ${input.liability}, now())
        ON CONFLICT (trigger_key) DO NOTHING
        RETURNING id::text AS id`;
    } catch (error) {
      return mapRefundDbError(error);
    }
    if (!inserted[0]) {
      // The same cause already created its refund.
      const existing = await tx.refund.findUniqueOrThrow({
        where: { triggerKey: input.triggerKey ?? '' },
      });
      return { refundId: existing.id, created: false };
    }
    // A prepayment can be turned into a liability only once, whatever the refunds' status: a FAILED
    // refund releases its reserve but keeps its liability (D-031), so the reserve alone is not enough.
    if (input.liability === 'PREPAYMENT' && !input.supersedes) {
      if ((await this.openPrepaymentMinor(tx, attempt)) < 0n) throw refundLimitExceeded();
    }
    await recordTransition(tx, {
      subjectType: 'REFUND',
      subjectId: id,
      paymentId: payment.id,
      from: null,
      to: 'REQUESTED',
      actor: input.actor,
      source: input.source,
      reasonCode: input.reasonCode,
      requestId: input.requestId ?? null,
    });
    if (!input.supersedes) {
      // One liability per refund chain (§2.3): a superseding refund posts nothing here.
      await this.postings.liability(tx, {
        rootRefundId: id,
        liability: input.liability,
        marketId: payment.marketId,
        currency: attempt.currency,
        orderId: payment.orderId,
        paymentId: payment.id,
        customerId: order.customerId,
        merchantId: order.merchantId,
        amountMinor: input.amountMinor,
        allocation: input.allocation,
      });
    }
    await this.outbox.append(tx, {
      eventType: REFUND_REQUESTED_EVENT,
      aggregateType: 'refund',
      aggregateId: id,
      payload: { refundId: id, orderId: payment.orderId, paymentId: payment.id },
    });
    return { refundId: id, created: true };
  }

  /**
   * The captured money not yet booked as a refund liability: captured − the root PREPAYMENT refunds
   * (P4/P8a) in ANY status. The same figure completion posts from (P3/P8b). Call under the locks.
   */
  async openPrepaymentMinor(tx: TransactionClient, attempt: Attempt): Promise<bigint> {
    const [booked] = await tx.$queryRaw<{ total: bigint }[]>`
      SELECT COALESCE(SUM(amount_minor), 0)::bigint AS total FROM refunds
       WHERE attempt_id = ${attempt.id}::uuid AND liability = 'PREPAYMENT' AND root_refund_id = id`;
    return attempt.capturedMinor - (booked?.total ?? 0n);
  }

  /**
   * An approved amendment lowered the payable of a paid order (§4.6, D-015): one automatic refund of
   * the difference, keyed `revision:<revisionId>`, with P8a, in the revision's transaction. Unlike
   * an order close it THROWS: the revision and its refund commit together or not at all. The caller
   * holds the order lock and the payment lock.
   */
  async refundOnRevision(
    tx: TransactionClient,
    attemptId: string,
    revisionId: string,
    newPayableMinor: bigint,
  ): Promise<void> {
    const chain = await this.lockChainForAttempt(tx, attemptId);
    if (chain.attempt.status !== 'CAPTURED') {
      throw conflict('PAYMENT_STATE_CONFLICT', 'The payment is not captured.');
    }
    const amount = (await this.openPrepaymentMinor(tx, chain.attempt)) - newPayableMinor;
    if (amount < 0n) {
      throw conflict('REVISION_TOTAL_INCREASE', 'The revised total exceeds the paid amount.');
    }
    if (amount === 0n) return;
    await this.createRefund(tx, chain, {
      amountMinor: amount,
      origin: 'AUTOMATIC',
      reasonCode: 'AMENDMENT_REDUCTION',
      liability: 'PREPAYMENT',
      triggerKey: `revision:${revisionId}`,
      actor: { type: 'SYSTEM' },
      source: 'SYSTEM',
    });
  }

  /**
   * One refund state per order for the customer-facing projection (order-lifecycle §6): the latest
   * refund of each chain, then the least settled one — FAILED, else any not yet succeeded, else
   * SUCCEEDED. Orders without a refund are absent.
   */
  /**
   * Refunds that reached the customer (T-ORDER-014), oldest first. A cash handover may be rounded
   * up to the market's cash increment, so what was handed over wins over the refunded amount.
   */
  async madeForOrder(
    orderId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ amountMinor: bigint; refundedAt: Date }[]> {
    const rows = await db.refund.findMany({
      where: { orderId, status: 'SUCCEEDED' },
      orderBy: [{ settledAt: 'asc' }, { id: 'asc' }],
      select: {
        amountMinor: true,
        settledAt: true,
        updatedAt: true,
        disbursement: { select: { paidMinor: true, status: true } },
      },
    });
    return rows.map((r) => ({
      amountMinor:
        r.disbursement?.status === 'CONFIRMED' ? r.disbursement.paidMinor : r.amountMinor,
      refundedAt: r.settledAt ?? r.updatedAt,
    }));
  }

  async statusByOrder(
    orderIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, RefundStatus>> {
    const out = new Map<string, RefundStatus>();
    if (orderIds.length === 0) return out;
    const rows = await db.refund.findMany({
      where: { orderId: { in: [...orderIds] } },
      select: { orderId: true, rootRefundId: true, status: true },
      orderBy: [{ createdAt: 'asc' }, { id: 'asc' }],
    });
    const chains = new Map<string, { orderId: string; status: RefundStatus }>();
    for (const r of rows) chains.set(r.rootRefundId, r);
    for (const { orderId, status } of chains.values()) {
      const current = out.get(orderId);
      if (current === undefined || status === 'FAILED' || current === 'SUCCEEDED') {
        out.set(orderId, status);
      }
    }
    return out;
  }

  /**
   * The order closed with money captured (§4.3): one automatic refund of the remaining refundable
   * amount, keyed `order-closed:<orderId>`, in the closing transaction. It NEVER throws: a throw
   * would block the D-006 expiry job forever, so a failure rolls back to a savepoint and leaves an
   * escalated `REFUND_PENDING_S4` case that the backfill later converts.
   */
  async refundOnOrderClosed(
    tx: TransactionClient,
    payment: Payment,
    cause: { to: string; reasonCode: string | null },
  ): Promise<void> {
    if (!payment.primaryAttemptId) return;
    const reason = automaticReasonForClose(cause.to, cause.reasonCode);
    // A failed fulfilment is a per-incident decision, never an automatic refund (§4.3, D-009).
    if (reason === 'FULFILMENT_FAILED') return;
    await this.withSavepoint(
      tx,
      'refund_on_close',
      async () => {
        const chain = await this.lockChainForAttempt(tx, payment.primaryAttemptId!);
        // Never more than is still reserved-free AND still an unbooked prepayment: a FAILED
        // amendment refund already has its liability and is retried by Finance (D-031).
        const amount = minBigint(
          refundableMinor(chain.attempt.capturedMinor, chain.attempt.refundReservedMinor),
          await this.openPrepaymentMinor(tx, chain.attempt),
        );
        if (amount <= 0n) return;
        await this.createRefund(tx, chain, {
          amountMinor: amount,
          origin: 'AUTOMATIC',
          reasonCode: reason,
          liability: 'PREPAYMENT',
          triggerKey: `order-closed:${payment.orderId}`,
          actor: { type: 'SYSTEM' },
          source: 'SYSTEM',
        });
      },
      (error) =>
        openCase(tx, {
          kind: 'REFUND_PENDING_S4',
          attemptId: payment.primaryAttemptId!,
          paymentId: payment.id,
          providerConfigId: null,
          status: 'ESCALATED',
          evidence: {
            type: 'ORDER_CLOSED_AFTER_CAPTURE',
            reason: `${cause.reasonCode ?? cause.to}:${errorClass(error)}`,
          },
        }),
    );
  }

  /**
   * An UNAPPLIED capture (§4.2 step 5): P10 (identified) or P11a, then the automatic full refund
   * `unapplied:<attemptId>`. A capture in another currency than the attempt's cannot be booked or
   * refunded without an FX engine (D-004): it stays an escalated case for Finance. Never throws.
   */
  async refundUnapplied(
    tx: TransactionClient,
    chain: LockedChain,
    p: { identified: boolean },
  ): Promise<void> {
    const { attempt, payment, order } = chain;
    await this.withSavepoint(
      tx,
      'refund_unapplied',
      async () => {
        await this.postings.unappliedCapture(tx, {
          attemptId: attempt.id,
          identified: p.identified,
          marketId: payment.marketId,
          currency: attempt.currency,
          orderId: payment.orderId,
          paymentId: payment.id,
          customerId: order.customerId,
          amountMinor: attempt.capturedMinor,
        });
        await this.createRefund(tx, chain, {
          amountMinor: refundableMinor(attempt.capturedMinor, attempt.refundReservedMinor),
          origin: 'AUTOMATIC',
          reasonCode: 'UNAPPLIED_CAPTURE',
          liability: p.identified ? 'UNAPPLIED_IDENTIFIED' : 'UNAPPLIED_RECEIPT',
          triggerKey: `unapplied:${attempt.id}`,
          actor: { type: 'SYSTEM' },
          source: 'SYSTEM',
        });
        // The provider kept its fee on this money too: P2 once P10 holds the capture (§4.7).
        await this.fees.postIfBooked(tx, attempt);
      },
      (error) =>
        openCase(tx, {
          kind: 'UNAPPLIED_CAPTURE',
          attemptId: attempt.id,
          paymentId: payment.id,
          providerConfigId: attempt.providerConfigId,
          status: 'ESCALATED',
          evidence: { type: 'AUTOMATIC_REFUND_FAILED', reason: errorClass(error) },
        }),
    );
  }

  private async withSavepoint(
    tx: TransactionClient,
    name: string,
    work: () => Promise<void>,
    onFailure: (error: unknown) => Promise<void>,
  ): Promise<void> {
    await tx.$executeRawUnsafe(`SAVEPOINT ${name}`);
    try {
      await work();
      await tx.$executeRawUnsafe(`RELEASE SAVEPOINT ${name}`);
    } catch (error) {
      await tx.$executeRawUnsafe(`ROLLBACK TO SAVEPOINT ${name}`);
      await onFailure(error);
    }
  }

  // ── provider evidence ───────────────────────────────────────────────────────

  /**
   * Applies one provider observation about one refund (response, status read or webhook), the ONLY
   * code that moves a refund to SUCCEEDED or FAILED. Idempotent and forward-only.
   */
  async applyObservation(
    tx: TransactionClient,
    refundId: string,
    obs: RefundObservation,
  ): Promise<RefundApplyResult> {
    const { order, payment, attempt, refund } = await this.lockChainForRefund(tx, refundId);
    const evidenceBad =
      (obs.livemode !== undefined && obs.livemode !== (attempt.providerMode === 'PRODUCTION')) ||
      (obs.currency !== undefined && obs.currency.toUpperCase() !== refund.currency) ||
      (obs.amountMinor !== undefined && obs.amountMinor !== refund.amountMinor) ||
      (obs.providerRefundRef !== undefined &&
        refund.providerRefundRef !== null &&
        obs.providerRefundRef !== refund.providerRefundRef);
    if (evidenceBad) {
      // Evidence that does not describe OUR refund is never applied; a person decides.
      await openCase(tx, {
        kind: 'REFUND_UNKNOWN',
        refundId: refund.id,
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: refund.providerConfigId,
        status: 'ESCALATED',
        evidence: { type: 'REFUND_EVIDENCE_MISMATCH', ref: obs.providerRefundRef ?? null },
      });
      return { outcome: 'ANOMALY', status: refund.status };
    }
    if (obs.providerRefundRef && !refund.providerRefundRef) {
      await tx.refund.update({
        where: { id: refund.id },
        data: { providerRefundRef: obs.providerRefundRef },
      });
    }
    const decision = decideRefundObservation(refund.status, obs.kind);
    switch (decision.kind) {
      case 'NOOP':
        return { outcome: 'STALE', status: refund.status };
      case 'DUPLICATE':
        return { outcome: 'DUPLICATE', status: refund.status };
      case 'DEFER':
        // Provider says succeeded before we ever called it: retry the event after R2 commits.
        throw conflict('REFUND_NOT_STARTED', 'The refund has not been started yet.');
      case 'CASE':
        await openCase(tx, {
          kind: decision.caseKind,
          refundId: refund.id,
          attemptId: attempt.id,
          paymentId: payment.id,
          providerConfigId: refund.providerConfigId,
          status: 'ESCALATED',
          evidence: {
            type: decision.reason,
            ref: obs.providerRefundRef ?? refund.providerRefundRef,
            amountMinor: refund.amountMinor.toString(),
          },
        });
        return { outcome: 'ANOMALY', status: refund.status };
      case 'APPLY':
        break;
    }
    const to = decision.to;
    const updated = await tx.refund.updateMany({
      where: { id: refund.id, status: refund.status, version: refund.version },
      data: {
        status: to,
        version: { increment: 1 },
        ...(to === 'SUCCEEDED' ? { settledAt: new Date() } : {}),
        ...(to === 'FAILED'
          ? { failureCode: (obs.failureCode ?? 'PROVIDER_FAILED').slice(0, 64) }
          : {}),
      },
    });
    if (updated.count !== 1) {
      throw conflict('REFUND_STATE_CONFLICT', 'The refund changed at the same time. Try again.');
    }
    await recordTransition(tx, {
      subjectType: 'REFUND',
      subjectId: refund.id,
      paymentId: payment.id,
      from: refund.status,
      to,
      actor: obs.decidedBy ? { type: 'USER', id: obs.decidedBy.userId } : { type: 'PROVIDER' },
      source: obs.source,
      reasonCode:
        obs.decidedBy?.reasonCode ??
        (to === 'SUCCEEDED' ? 'PROVIDER_SUCCEEDED' : 'PROVIDER_FAILED'),
      providerEventId: obs.providerEventId ?? null,
    });
    // The attempt's counters moved with the status (refunds_counters trigger).
    await resolveCases(tx, {
      subjectType: 'REFUND',
      subjectId: refund.id,
      kinds: ['REFUND_UNKNOWN'],
      resolution: 'PROVIDER_CONFIRMED',
    });
    if (to === 'SUCCEEDED') {
      await this.postings.disbursed(tx, {
        refundId: refund.id,
        marketId: payment.marketId,
        currency: attempt.currency,
        orderId: payment.orderId,
        paymentId: payment.id,
        customerId: order.customerId,
        amountMinor: refund.amountMinor,
      });
      if (refund.reasonCode === 'UNAPPLIED_CAPTURE') {
        // The unapplied money went back to the customer: its informational cases are over.
        await resolveCases(tx, {
          subjectType: 'ATTEMPT',
          subjectId: attempt.id,
          kinds: ['UNAPPLIED_CAPTURE', 'AMOUNT_MISMATCH'],
          resolution: 'REFUNDED',
        });
      }
    } else {
      // The liability stays in refunds_payable; Finance proposes a superseding refund (D-031).
      await openCase(tx, {
        kind: 'REFUND_FAILED',
        refundId: refund.id,
        attemptId: attempt.id,
        paymentId: payment.id,
        providerConfigId: refund.providerConfigId,
        status: 'ESCALATED',
        evidence: {
          type: 'REFUND_FAILED',
          reason: (obs.failureCode ?? 'PROVIDER_FAILED').slice(0, 64),
        },
      });
    }
    await this.outbox.append(tx, {
      eventType: to === 'SUCCEEDED' ? 'refund.succeeded' : 'refund.failed',
      aggregateType: 'refund',
      aggregateId: refund.id,
      payload: { refundId: refund.id, orderId: payment.orderId, paymentId: payment.id },
    });
    return { outcome: 'APPLIED', status: to };
  }
}
