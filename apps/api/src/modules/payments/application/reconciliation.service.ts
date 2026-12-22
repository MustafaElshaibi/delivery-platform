import { Injectable } from '@nestjs/common';
import { metrics } from '@opentelemetry/api';
import { randomUUID } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import type { PaymentProviderOutcome } from '../domain/payment-provider.js';
import {
  CHECKABLE_CASE_KINDS,
  nextCheckDelaySeconds,
  RECHECKABLE_CASE_KINDS,
  sanitizeCode,
  shouldEscalate,
  type CheckResult,
  type ReconciliationSettings,
} from '../domain/reconciliation.js';
import { errorClass } from '../domain/webhook-event.js';
import { OnlinePaymentsService } from './online-payments.service.js';
import { OrderPaymentRegistry } from './order-payment.port.js';
import { openCase, recordTransition, type TransitionSource } from './payment-records.js';
import { PaymentRegistryService } from './payment-registry.service.js';
import { RefundExecutionService } from './refund-execution.service.js';

/** A claim must outlive a slow provider read (several 15 s calls). */
const LEASE_SECONDS = 300;
const MAX_EVIDENCE = 50;
const SOURCE: TransitionSource = 'RECONCILIATION';
/** A refund case that saw evidence not describing our refund is never closed automatically. */
const MISMATCH_EVIDENCE = 'REFUND_EVIDENCE_MISMATCH';

export type CheckTrigger = 'JOB' | 'ADMIN';

export interface ClaimedCase {
  id: string;
  kind: string;
  subjectType: string;
  subjectId: string;
  paymentId: string;
  marketId: string;
  token: string;
  checkCount: number;
  firstSeenAt: Date;
  /** The database clock at the claim. */
  now: Date;
}

/** Sanitized facts about what the provider holds: ids, states and money only. */
export interface ProviderSnapshot {
  ref?: string;
  status?: string;
  amountMinor?: string;
  currency?: string;
  livemode?: boolean;
}

export interface Probe {
  result: CheckResult;
  code?: string;
  snapshot?: ProviderSnapshot;
}

export interface CheckReport {
  result: CheckResult;
  resolved: boolean;
  status: string;
  /** The case version after this check: a later decision must still see it. */
  version: number;
}

const checks = metrics
  .getMeter('delivery-platform')
  .createCounter('payments.reconciliation.checks', {
    description: 'Reconciliation checks by what the provider answered',
  });

/**
 * The reconciliation engine (ADR-0036 §7, T-PAYMENT-005): claims one case with a lease, reads the
 * ORIGINAL provider outside any transaction, applies only what it answers through the same
 * functions as webhooks, and records the check. It never guesses an outcome, never consults the
 * route resolver and never creates a refund.
 */
@Injectable()
export class ReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly online: OnlinePaymentsService,
    private readonly execution: RefundExecutionService,
    private readonly registry: PaymentRegistryService,
    private readonly orders: OrderPaymentRegistry,
    private readonly policies: PolicyResolver,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(ReconciliationService.name);
  }

  settingsFor(marketId: string, db?: TransactionClient): Promise<ReconciliationSettings> {
    return this.policies.require('payments.reconciliation', { marketId }, db);
  }

  // ── opening cases for what nothing else reported (§7.1) ─────────────────────

  /**
   * Stuck work without a case: a create that never finished (crash), an attempt processing or a
   * refund waiting for too long, and anything UNKNOWN (e.g. after a database restore). Returns how
   * many cases were opened.
   */
  async openStuckCases(limit = 200): Promise<number> {
    const markets = await this.prisma.$queryRaw<{ market_id: string }[]>`
      SELECT market_id::text AS market_id FROM payment_attempts
       WHERE status IN ('CREATED', 'UNKNOWN', 'PENDING')
      UNION
      SELECT market_id::text FROM refunds WHERE status IN ('PROCESSING', 'UNKNOWN')`;
    let opened = 0;
    for (const { market_id } of markets) {
      const settings = await this.settingsFor(market_id);
      opened += await this.openAttemptCases(market_id, settings, limit);
      opened += await this.openRefundCases(market_id, settings, limit);
    }
    return opened;
  }

  private async openAttemptCases(
    marketId: string,
    s: ReconciliationSettings,
    limit: number,
  ): Promise<number> {
    const due = await this.prisma.$queryRaw<
      { id: string; payment_id: string; config_id: string; has_ref: boolean; status: string }[]
    >`
      SELECT a.id::text AS id, a.payment_id::text AS payment_id,
             a.provider_config_id::text AS config_id, a.status::text AS status,
             (a.provider_session_ref IS NOT NULL OR a.provider_payment_ref IS NOT NULL) AS has_ref
        FROM payment_attempts a
       WHERE a.market_id = ${marketId}::uuid
         AND ((a.status IN ('CREATED', 'UNKNOWN')
               AND a.created_at < now() - make_interval(secs => ${s.firstDelaySeconds}::double precision))
           OR (a.status = 'PENDING' AND COALESCE(
                 (SELECT max(t.created_at) FROM payment_transitions t
                   WHERE t.subject_type = 'ATTEMPT' AND t.subject_id = a.id AND t.to_status = 'PENDING'),
                 a.created_at) < now() - make_interval(secs => ${s.attemptPendingSeconds}::double precision)))
         AND NOT EXISTS (SELECT 1 FROM payment_reconciliation_cases c
                          WHERE c.subject_type = 'ATTEMPT' AND c.subject_id = a.id
                            AND c.kind IN ('ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT_UNKNOWN')
                            AND c.status <> 'RESOLVED')
       ORDER BY a.created_at
       LIMIT ${limit}`;
    for (const a of due) {
      await this.prisma.$transaction((tx) =>
        openCase(tx, {
          kind: a.status !== 'PENDING' && !a.has_ref ? 'ATTEMPT_CREATE_UNKNOWN' : 'ATTEMPT_UNKNOWN',
          attemptId: a.id,
          paymentId: a.payment_id,
          providerConfigId: a.config_id,
          status: 'OPEN',
          evidence: { type: 'STUCK_ATTEMPT', reason: a.status },
        }),
      );
    }
    return due.length;
  }

  private async openRefundCases(
    marketId: string,
    s: ReconciliationSettings,
    limit: number,
  ): Promise<number> {
    const due = await this.prisma.$queryRaw<
      {
        id: string;
        attempt_id: string;
        payment_id: string;
        config_id: string;
        status: string;
      }[]
    >`
      SELECT r.id::text AS id, r.attempt_id::text AS attempt_id, r.payment_id::text AS payment_id,
             r.provider_config_id::text AS config_id, r.status::text AS status
        FROM refunds r
       WHERE r.market_id = ${marketId}::uuid AND r.method = 'PROVIDER'
         AND (r.status = 'UNKNOWN'
           OR (r.status = 'PROCESSING' AND COALESCE(r.processing_started_at, r.created_at)
                 < now() - make_interval(secs => ${s.refundPendingSeconds}::double precision)))
         AND NOT EXISTS (SELECT 1 FROM payment_reconciliation_cases c
                          WHERE c.subject_type = 'REFUND' AND c.subject_id = r.id
                            AND c.kind = 'REFUND_UNKNOWN' AND c.status <> 'RESOLVED')
       ORDER BY r.created_at
       LIMIT ${limit}`;
    for (const r of due) {
      await this.prisma.$transaction((tx) =>
        openCase(tx, {
          kind: 'REFUND_UNKNOWN',
          refundId: r.id,
          attemptId: r.attempt_id,
          paymentId: r.payment_id,
          providerConfigId: r.config_id,
          status: 'OPEN',
          evidence: { type: 'STUCK_REFUND', reason: r.status },
        }),
      );
    }
    return due.length;
  }

  // ── claiming (§1: a short transaction, a lease, SKIP LOCKED) ────────────────

  /** The next due case for the job, or `null`. Two workers never get the same one. */
  async claimDue(): Promise<ClaimedCase | null> {
    for (let skipped = 0; skipped < 50; skipped += 1) {
      const claim = await this.claim(null);
      if (!claim) return null;
      if (claim.checkCount > 0) return claim;
      // A new case waits its first delay, which is a per-market setting.
      const settings = await this.settingsFor(claim.marketId);
      const dueAt = claim.firstSeenAt.getTime() + settings.firstDelaySeconds * 1000;
      if (claim.now.getTime() >= dueAt) return claim;
      await this.prisma.paymentReconciliationCase.updateMany({
        where: { id: claim.id, leaseToken: claim.token },
        data: { nextCheckAt: new Date(dueAt), leaseToken: null, lockedUntil: null },
      });
    }
    return null;
  }

  /** Claims one case for a person's recheck or decision, due or not. */
  claimById(caseId: string): Promise<ClaimedCase | null> {
    return this.claim(caseId);
  }

  private async claim(caseId: string | null): Promise<ClaimedCase | null> {
    const token = randomUUID();
    const kinds: readonly string[] = caseId ? RECHECKABLE_CASE_KINDS : CHECKABLE_CASE_KINDS;
    const rows = await this.prisma.$queryRaw<(Omit<ClaimedCase, 'token'> & object)[]>`
      WITH picked AS (
        SELECT c.id FROM payment_reconciliation_cases c
         WHERE c.kind = ANY(${[...kinds]}::text[])
           AND (c.locked_until IS NULL OR c.locked_until < now())
           AND CASE WHEN ${caseId}::uuid IS NULL
                    THEN c.status IN ('OPEN', 'ESCALATED') AND c.next_check_at <= now()
                    ELSE c.id = ${caseId}::uuid AND c.status <> 'RESOLVED' END
         ORDER BY c.next_check_at
         LIMIT 1
           FOR UPDATE SKIP LOCKED)
      UPDATE payment_reconciliation_cases u
         SET locked_until = now() + make_interval(secs => ${LEASE_SECONDS}::double precision),
             lease_token = ${token}, updated_at = now()
        FROM picked, payments p
       WHERE u.id = picked.id AND p.id = u.payment_id
      RETURNING u.id::text AS id, u.kind, u.subject_type AS "subjectType",
                u.subject_id::text AS "subjectId", u.payment_id::text AS "paymentId",
                p.market_id::text AS "marketId", u.check_count AS "checkCount",
                u.first_seen_at AS "firstSeenAt", now() AS now`;
    const row = rows[0];
    return row ? { ...row, token } : null;
  }

  // ── one check ───────────────────────────────────────────────────────────────

  /** Reads the provider for a claimed case, applies the answer and records the check. */
  async check(claim: ClaimedCase, trigger: CheckTrigger): Promise<CheckReport> {
    let probe: Probe;
    try {
      probe =
        claim.subjectType === 'REFUND'
          ? await this.probeRefund(claim)
          : await this.probeAttempt(claim);
    } catch (error) {
      this.logger.warn(
        { caseId: claim.id, errorClass: errorClass(error) },
        'Reconciliation check failed',
      );
      probe = { result: 'ERROR', code: errorClass(error) };
    }
    checks.add(1, { result: probe.result, kind: claim.kind });
    return this.record(claim, probe, trigger);
  }

  private async probeAttempt(claim: ClaimedCase): Promise<Probe> {
    const attempt = await this.prisma.paymentAttempt.findUnique({ where: { id: claim.subjectId } });
    if (!attempt) return { result: 'INCONCLUSIVE', code: 'NO_SUBJECT' };
    if (claim.kind === 'FEE_NOT_REPORTED') return this.probeFee(claim, attempt);
    if (attemptIsCertain(attempt.status, claim.kind)) {
      // Another path (a webhook, the return page) got the evidence first.
      await this.online.expireIfOrderClosed(attempt.id);
      return { result: 'CONFIRMED' };
    }
    // Only the provider the attempt is bound to: never the route resolver (D-018a).
    const adapter = this.registry.adapterFor(attempt.providerKey);
    if (!adapter) return { result: 'INCONCLUSIVE', code: 'NO_ADAPTER' };

    if (attempt.providerSessionRef || attempt.providerPaymentRef) {
      const outcome = await adapter.status({
        providerPaymentId: attempt.providerPaymentRef ?? '',
        ...(attempt.providerSessionRef ? { providerSessionRef: attempt.providerSessionRef } : {}),
      });
      return this.applyAttemptOutcome(claim, outcome);
    }
    if (attempt.status !== 'CREATED' && attempt.status !== 'UNKNOWN') {
      return { result: 'INCONCLUSIVE', code: 'NO_REFERENCE' };
    }

    const window = await this.replayWindow(claim.marketId, attempt);
    if (window) {
      // Inside the window: the SAME key, which returns the same session and moves no money.
      let outcome: PaymentProviderOutcome;
      try {
        outcome = await adapter.initiate(this.online.createRequest(attempt, window.deadline));
      } catch {
        outcome = { kind: 'UNKNOWN', code: 'PROVIDER_ERROR' };
      }
      await this.online.applyCreateOutcome(attempt.id, outcome);
      if (outcome.kind === 'UNKNOWN') {
        return { result: 'INCONCLUSIVE', code: sanitizeCode(outcome.code) };
      }
      // A replay may return the ORIGINAL response: read what has happened since.
      const after = await this.prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: attempt.id },
      });
      if (after.status === 'REQUIRES_ACTION' && after.providerSessionRef) {
        await this.online.syncAttempt(after.id, SOURCE);
      }
      return this.attemptProbeAfter(claim, snapshotOf(outcome));
    }

    const found = await this.online.lookupAttempt(attempt.id, SOURCE);
    if (found === 'FOUND') return this.attemptProbeAfter(claim);
    if (found === 'NONE') return { result: 'NOT_FOUND' };
    return { result: found === 'ERROR' ? 'ERROR' : 'INCONCLUSIVE', code: `LOOKUP_${found}` };
  }

  /** A person's later read for a fee the automatic reads never got (§4.7). */
  private async probeFee(
    claim: ClaimedCase,
    attempt: {
      id: string;
      providerKey: string;
      providerPaymentRef: string | null;
      providerSessionRef: string | null;
      feeMinor: bigint | null;
    },
  ): Promise<Probe> {
    if (attempt.feeMinor !== null) return { result: 'CONFIRMED' };
    const adapter = this.registry.adapterFor(attempt.providerKey);
    if (!adapter) return { result: 'INCONCLUSIVE', code: 'NO_ADAPTER' };
    const outcome = await adapter.status({
      providerPaymentId: attempt.providerPaymentRef ?? '',
      ...(attempt.providerSessionRef ? { providerSessionRef: attempt.providerSessionRef } : {}),
    });
    const observation = this.online.observationFrom(outcome, SOURCE);
    if (observation) {
      await this.prisma.$transaction((tx) =>
        this.online.applyProviderObservation(tx, claim.subjectId, observation),
      );
    }
    const after = await this.prisma.paymentAttempt.findUniqueOrThrow({
      where: { id: attempt.id },
    });
    const snapshot = snapshotOf(outcome);
    return after.feeMinor !== null
      ? { result: 'CONFIRMED', snapshot }
      : { result: 'INCONCLUSIVE', code: 'FEE_NOT_REPORTED', snapshot };
  }

  private async applyAttemptOutcome(
    claim: ClaimedCase,
    outcome: PaymentProviderOutcome,
  ): Promise<Probe> {
    const observation = this.online.observationFrom(outcome, SOURCE);
    if (!observation) {
      return {
        result: 'INCONCLUSIVE',
        code: sanitizeCode(outcome.kind === 'UNKNOWN' ? outcome.code : outcome.kind),
      };
    }
    await this.prisma.$transaction((tx) =>
      this.online.applyProviderObservation(tx, claim.subjectId, observation),
    );
    await this.online.expireIfOrderClosed(claim.subjectId);
    return this.attemptProbeAfter(claim, snapshotOf(outcome));
  }

  private async attemptProbeAfter(claim: ClaimedCase, snapshot?: ProviderSnapshot): Promise<Probe> {
    const attempt = await this.prisma.paymentAttempt.findUniqueOrThrow({
      where: { id: claim.subjectId },
    });
    return {
      result: attemptIsCertain(attempt.status, claim.kind) ? 'CONFIRMED' : 'PENDING',
      ...(snapshot ? { snapshot } : {}),
    };
  }

  /** The deadline to replay a create against, or `null` when a replay is not allowed. */
  private async replayWindow(
    marketId: string,
    attempt: { orderId: string; createdAt: Date },
  ): Promise<{ deadline: Date } | null> {
    const settings = await this.settingsFor(marketId);
    const order = await this.prisma.$transaction((tx) =>
      this.orders.get().lockOrder(tx, attempt.orderId),
    );
    const age = (order.now.getTime() - attempt.createdAt.getTime()) / 1000;
    // A replay for an order that can no longer be paid could create a payable session.
    if (
      order.status !== 'AWAITING_PAYMENT' ||
      !order.paymentDeadline ||
      order.now.getTime() >= order.paymentDeadline.getTime() ||
      age >= settings.idempotencyReplayWindowSeconds
    ) {
      return null;
    }
    return { deadline: order.paymentDeadline };
  }

  private async probeRefund(claim: ClaimedCase): Promise<Probe> {
    const refund = await this.prisma.refund.findUnique({ where: { id: claim.subjectId } });
    if (!refund) return { result: 'INCONCLUSIVE', code: 'NO_SUBJECT' };
    if (refund.status === 'SUCCEEDED' || refund.status === 'FAILED') {
      return (await this.sawMismatch(claim.id))
        ? { result: 'INCONCLUSIVE', code: 'EVIDENCE_MISMATCH' }
        : { result: 'CONFIRMED' };
    }
    if (refund.status === 'REQUESTED') return { result: 'INCONCLUSIVE', code: 'NOT_STARTED' };
    // A read only. A refund create is never repeated from here, inside the window or outside it.
    const outcome = await this.execution.readRefund(refund.id);
    if (!outcome) return { result: 'INCONCLUSIVE', code: 'NO_REFERENCE' };
    if (outcome.kind === 'NOT_FOUND') {
      // A refund the provider once named cannot later count as never having existed.
      return refund.providerRefundRef
        ? { result: 'INCONCLUSIVE', code: 'KNOWN_REFUND_NOT_FOUND' }
        : { result: 'NOT_FOUND' };
    }
    if (outcome.kind === 'UNKNOWN' || outcome.kind === 'UNSUPPORTED') {
      return {
        result: 'INCONCLUSIVE',
        code: sanitizeCode(outcome.kind === 'UNKNOWN' ? outcome.code : outcome.kind),
      };
    }
    const applied = await this.execution.applyRead(refund.id, outcome, SOURCE);
    const snapshot = refundSnapshot(outcome);
    if (applied?.outcome === 'ANOMALY') {
      return { result: 'INCONCLUSIVE', code: 'EVIDENCE_MISMATCH', snapshot };
    }
    const after = await this.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    return {
      result: after.status === 'SUCCEEDED' || after.status === 'FAILED' ? 'CONFIRMED' : 'PENDING',
      snapshot,
    };
  }

  private async sawMismatch(caseId: string): Promise<boolean> {
    const rows = await this.prisma.$queryRaw<{ n: number }[]>`
      SELECT 1 AS n FROM payment_reconciliation_cases
       WHERE id = ${caseId}::uuid
         AND evidence @> ${JSON.stringify([{ type: MISMATCH_EVIDENCE }])}::jsonb`;
    return rows.length > 0;
  }

  // ── recording (conditional on the lease) ────────────────────────────────────

  private async record(
    claim: ClaimedCase,
    probe: Probe,
    trigger: CheckTrigger,
  ): Promise<CheckReport> {
    const settings = await this.settingsFor(claim.marketId);
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.$queryRaw<{ now: Date }[]>`
        SELECT now() AS now FROM payment_reconciliation_cases
         WHERE id = ${claim.id}::uuid FOR UPDATE`;
      const now = rows[0]!.now;
      const row = await tx.paymentReconciliationCase.findUniqueOrThrow({ where: { id: claim.id } });
      if (row.leaseToken !== claim.token) {
        // The lease expired and someone else holds the case: their record counts.
        return this.report(probe.result, row);
      }
      const entry = {
        type: 'CHECK',
        source: trigger,
        result: probe.result,
        ...(probe.code ? { reason: probe.code } : {}),
        ...probe.snapshot,
        at: now.toISOString(),
      };
      const previous = Array.isArray(row.evidence) ? row.evidence : [];
      // The first entry says why the case exists; the newest checks are what a decision reads.
      const evidence =
        previous.length < MAX_EVIDENCE
          ? [...previous, entry]
          : [previous[0]!, ...previous.slice(-(MAX_EVIDENCE - 2)), entry];
      const release = { leaseToken: null, lockedUntil: null, evidence };
      const resolution = probe.snapshot ? { ...probe.snapshot, at: now.toISOString() } : undefined;

      if (row.status === 'RESOLVED') {
        // Resolved by the apply itself, together with the state change it proves.
        const updated = await tx.paymentReconciliationCase.update({
          where: { id: row.id },
          data: { ...release, ...(resolution ? { resolutionEvidence: resolution } : {}) },
        });
        return this.report(probe.result, updated);
      }
      const checkCount = row.checkCount + 1;
      if (probe.result === 'CONFIRMED') {
        const updated = await tx.paymentReconciliationCase.update({
          where: { id: row.id },
          data: {
            ...release,
            checkCount,
            status: 'RESOLVED',
            resolution: 'PROVIDER_CONFIRMED',
            resolvedAt: now,
            ...(resolution ? { resolutionEvidence: resolution } : {}),
            version: { increment: 1 },
          },
        });
        await this.transition(tx, row, 'RESOLVED', 'PROVIDER_CONFIRMED');
        return this.report(probe.result, updated);
      }

      const age = (now.getTime() - row.firstSeenAt.getTime()) / 1000;
      let status = row.status;
      // §2.6: new provider evidence ("the object exists") withdraws a pending not-found proposal.
      const withdrawn = status === 'RESOLUTION_PROPOSED' && probe.result === 'PENDING';
      if (withdrawn) status = 'ESCALATED';
      if (status === 'OPEN' && shouldEscalate(checkCount, age, settings)) status = 'ESCALATED';
      const delay = nextCheckDelaySeconds(checkCount, settings, Math.random());
      const updated = await tx.paymentReconciliationCase.update({
        where: { id: row.id },
        data: {
          ...release,
          checkCount,
          status,
          nextCheckAt: new Date(now.getTime() + delay * 1000),
          ...(status === 'ESCALATED' && !row.escalatedAt ? { escalatedAt: now } : {}),
          ...(withdrawn ? { proposedBy: null, proposedAt: null } : {}),
          version: { increment: 1 },
        },
      });
      if (status !== row.status) {
        await this.transition(
          tx,
          row,
          status,
          withdrawn ? 'PROVIDER_EVIDENCE' : 'THRESHOLD_REACHED',
        );
      }
      return this.report(probe.result, updated);
    });
  }

  private report(result: CheckResult, row: { status: string; version: number }): CheckReport {
    return {
      result,
      resolved: row.status === 'RESOLVED',
      status: row.status,
      version: row.version,
    };
  }

  private async transition(
    tx: TransactionClient,
    row: { id: string; paymentId: string | null; status: string },
    to: string,
    reasonCode: string,
  ): Promise<void> {
    if (!row.paymentId) return;
    await recordTransition(tx, {
      subjectType: 'CASE',
      subjectId: row.id,
      paymentId: row.paymentId,
      from: row.status,
      to,
      actor: { type: 'SYSTEM' },
      source: SOURCE,
      reasonCode,
    });
  }

  // ── the job's pass ──────────────────────────────────────────────────────────

  /** Checks up to `limit` due cases, one claim at a time. Returns how many were checked. */
  async runDue(limit = 50): Promise<number> {
    let checked = 0;
    while (checked < limit) {
      const claim = await this.claimDue();
      if (!claim) break;
      try {
        await this.check(claim, 'JOB');
      } catch (error) {
        // The lease expires and the case is picked up again.
        this.logger.error(
          { caseId: claim.id, errorClass: errorClass(error) },
          'Reconciliation record failed',
        );
      }
      checked += 1;
    }
    return checked;
  }
}

/** Whether the attempt's state already answers what the case asked. */
function attemptIsCertain(status: string, kind: string): boolean {
  if (status === 'CREATED' || status === 'UNKNOWN') return false;
  // "Processing for too long" is only answered once the payment ends.
  return kind === 'ATTEMPT_CREATE_UNKNOWN' || status !== 'PENDING';
}

function snapshotOf(outcome: PaymentProviderOutcome): ProviderSnapshot {
  // Explicit fields only: the hosted URL and metadata never reach the evidence.
  if (outcome.kind === 'SUCCEEDED') {
    return {
      ref: outcome.providerPaymentId,
      status: outcome.kind,
      ...(outcome.capture
        ? {
            amountMinor: outcome.capture.amountMinor.toString(),
            currency: outcome.capture.currency,
            livemode: outcome.capture.livemode,
          }
        : {}),
    };
  }
  if (outcome.kind === 'REQUIRES_ACTION') {
    const ref = outcome.providerSessionRef ?? outcome.providerPaymentId;
    return { status: outcome.kind, ...(ref ? { ref } : {}) };
  }
  if (outcome.kind === 'PROCESSING') {
    return { ref: outcome.providerPaymentId, status: outcome.kind };
  }
  return { status: outcome.kind };
}

function refundSnapshot(outcome: {
  kind: string;
  providerRefundRef?: string;
  amountMinor?: bigint;
  currency?: string;
  livemode?: boolean;
}): ProviderSnapshot {
  return {
    status: outcome.kind,
    ...(outcome.providerRefundRef ? { ref: outcome.providerRefundRef } : {}),
    ...(outcome.amountMinor !== undefined ? { amountMinor: outcome.amountMinor.toString() } : {}),
    ...(outcome.currency ? { currency: outcome.currency } : {}),
    ...(outcome.livemode !== undefined ? { livemode: outcome.livemode } : {}),
  };
}
