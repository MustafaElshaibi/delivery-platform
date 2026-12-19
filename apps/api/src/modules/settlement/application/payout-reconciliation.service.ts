import { randomUUID } from 'node:crypto';
import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { PAYOUT_CASE_ESCALATED } from '../domain/payout-events.js';
import type { PayoutProviderOutcome } from '../domain/payout-provider.js';
import {
  type CheckResult,
  nextCheckDelaySeconds,
  notFoundRefusal,
  type PayoutReconciliationSettings,
  type RecordedCheck,
  shouldEscalate,
} from '../domain/payout-reconciliation.js';
import { CHECKABLE, openPayoutCase } from './payout-cases.js';
import { withDeadline } from './payout-provider-call.js';
import { PayoutProviderService } from './payout-provider.service.js';
import type { ConfiguredPayoutProvider } from './payout-provider.token.js';
import { PAYOUT_PROVIDER } from './payout-provider.token.js';
import { PayoutService, type PayoutStep } from './payout.service.js';
import { type Actor, fourEyesRequired } from './settlement-actor.js';

/** A claim must outlive a slow provider read. */
const LEASE_SECONDS = 300;

export interface ClaimedCase {
  id: string;
  payoutId: string;
  kind: string;
  token: string;
}

const invalid = (code: string, message: string) => new DomainError('RULE_VIOLATION', code, message);
const wrongState = (message: string) => new DomainError('CONFLICT', 'PAYOUT_STATE', message);

const resultOf = (outcome: PayoutProviderOutcome, applied: string): CheckResult => {
  switch (outcome.kind) {
    case 'NOT_FOUND':
      return 'NOT_FOUND';
    case 'ACCEPTED':
      return 'PENDING';
    case 'UNKNOWN':
    case 'UNSUPPORTED':
      return 'INCONCLUSIVE';
    default:
      return applied === 'CASE_OPENED' ? 'MISMATCH' : 'CONFIRMED';
  }
};

/**
 * `PayoutReconciliationJob`'s engine (settlement-lifecycle §5.3). It opens cases for payouts left in
 * UNKNOWN or too long in PROCESSING, claims one with a lease (SKIP LOCKED), reads the provider
 * OUTSIDE any transaction, and applies only what the provider answers, through the same function
 * as the worker and the webhooks. It never guesses: "not found" is only evidence for a proposal
 * that a second person approves. Times come from the `now` the caller passes.
 */
@Injectable()
export class PayoutReconciliationService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutService,
    private readonly provider: PayoutProviderService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    private readonly logger: PinoLogger,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly adapter: ConfiguredPayoutProvider = null,
  ) {
    this.logger.setContext(PayoutReconciliationService.name);
  }

  settingsFor(marketId: string, db?: TransactionClient): Promise<PayoutReconciliationSettings> {
    return this.policies.require('settlement.reconciliation', { marketId }, db);
  }

  /** The job's cadence: the platform-scope policy (a market may differ for its own thresholds). */
  async sweepSeconds(): Promise<number> {
    return (await this.policies.require('settlement.reconciliation', {})).sweepSeconds;
  }

  // ── opening cases for what nothing else reported ────────────────────────────────────────────

  /**
   * UNKNOWN payouts (any method) and provider payouts PROCESSING for longer than the policy allows
   * get a case, and open cases past the escalation thresholds are marked escalated. Returns how
   * many cases were opened.
   */
  async openStuckCases(now: Date = new Date(), limit = 200): Promise<number> {
    const rows = await this.prisma.$queryRaw<
      {
        id: string;
        market_id: string;
        status: string;
        method: string;
        processing_at: Date | null;
      }[]
    >`
      SELECT p.id::text AS id, p.market_id::text AS market_id, p.status, p.method, p.processing_at
        FROM settlement_payouts p
       WHERE (p.status = 'UNKNOWN' OR (p.status = 'PROCESSING' AND p.method = 'PROVIDER'))
         AND NOT EXISTS (SELECT 1 FROM settlement_payout_cases c
                          WHERE c.payout_id = p.id AND c.status = 'OPEN'
                            AND c.kind IN ('UNKNOWN_OUTCOME', 'PROCESSING_STALE'))
       ORDER BY p.id LIMIT ${limit}`;
    let opened = 0;
    const cache = new Map<string, PayoutReconciliationSettings>();
    for (const row of rows) {
      let settings = cache.get(row.market_id);
      if (!settings) {
        settings = await this.settingsFor(row.market_id);
        cache.set(row.market_id, settings);
      }
      const unknown = row.status === 'UNKNOWN';
      const ageSeconds = row.processing_at
        ? (now.getTime() - row.processing_at.getTime()) / 1000
        : 0;
      if (!unknown && ageSeconds < settings.processingStaleSeconds) continue;
      const nextCheckAt = new Date(now.getTime() + settings.firstDelaySeconds * 1000);
      const did = await openPayoutCase(this.prisma, {
        payoutId: row.id,
        kind: unknown ? 'UNKNOWN_OUTCOME' : 'PROCESSING_STALE',
        // Only provider payouts are read; a manual one waits for its person (and escalates).
        nextCheckAt: row.method === 'PROVIDER' ? nextCheckAt : undefined,
      });
      if (did) opened += 1;
    }
    await this.escalateDue(now);
    return opened;
  }

  /** Marks open checkable cases past `escalateAfterChecks` or `escalateAfterSeconds` and tells Finance. */
  async escalateDue(now: Date): Promise<number> {
    const open = await this.prisma.$queryRaw<
      { id: string; payout_id: string; market_id: string; checks: number; created_at: Date }[]
    >`
      SELECT c.id::text AS id, c.payout_id::text AS payout_id, p.market_id::text AS market_id,
             c.checks, c.created_at
        FROM settlement_payout_cases c JOIN settlement_payouts p ON p.id = c.payout_id
       WHERE c.status = 'OPEN' AND c.escalated_at IS NULL
         AND c.kind IN ('UNKNOWN_OUTCOME', 'PROCESSING_STALE')
       ORDER BY c.created_at LIMIT 200`;
    let escalated = 0;
    for (const c of open) {
      const settings = await this.settingsFor(c.market_id);
      if (!shouldEscalate(c.checks, (now.getTime() - c.created_at.getTime()) / 1000, settings))
        continue;
      if (await this.escalate(this.prisma, c.id, c.payout_id, now)) escalated += 1;
    }
    return escalated;
  }

  private async escalate(
    db: PrismaService | TransactionClient,
    caseId: string,
    payoutId: string,
    now: Date,
  ): Promise<boolean> {
    // The mark and the notice are one transaction: neither can exist without the other.
    const run = async (tx: TransactionClient): Promise<boolean> => {
      const marked = await tx.settlementPayoutCase.updateMany({
        where: { id: caseId, status: 'OPEN', escalatedAt: null },
        data: { escalatedAt: now },
      });
      if (marked.count !== 1) return false;
      await this.outbox.append(tx, {
        eventType: PAYOUT_CASE_ESCALATED,
        aggregateType: 'settlement_payout',
        aggregateId: payoutId,
        payload: { payoutId, caseId },
      });
      return true;
    };
    return '$transaction' in db ? db.$transaction(run) : run(db);
  }

  // ── claiming (a short statement, a lease, SKIP LOCKED) ──────────────────────────────────────

  /** The next due provider case, or null. Two workers never get the same one. */
  async claimDue(now: Date): Promise<ClaimedCase | null> {
    const token = randomUUID();
    const leaseUntil = new Date(now.getTime() + LEASE_SECONDS * 1000);
    const rows = await this.prisma.$queryRaw<{ id: string; payout_id: string; kind: string }[]>`
      WITH picked AS (
        SELECT c.id FROM settlement_payout_cases c
          JOIN settlement_payouts p ON p.id = c.payout_id
         WHERE c.status = 'OPEN' AND c.kind = ANY(${[...CHECKABLE]}::text[])
           AND p.method = 'PROVIDER' AND c.next_check_at <= ${now}::timestamptz
           AND (c.lease_until IS NULL OR c.lease_until < ${now}::timestamptz)
         ORDER BY c.next_check_at
         LIMIT 1
           FOR UPDATE OF c SKIP LOCKED)
      UPDATE settlement_payout_cases u
         SET lease_until = ${leaseUntil}::timestamptz, lease_token = ${token}::uuid
        FROM picked WHERE u.id = picked.id
      RETURNING u.id::text AS id, u.payout_id::text AS payout_id, u.kind`;
    const row = rows[0];
    return row ? { id: row.id, payoutId: row.payout_id, kind: row.kind, token } : null;
  }

  /** Checks every due case (bounded). Returns how many were checked. */
  async runDue(now: Date = new Date(), max = 25): Promise<number> {
    let checked = 0;
    for (; checked < max; checked += 1) {
      const claim = await this.claimDue(now);
      if (!claim) break;
      try {
        await this.check(claim, now);
      } catch (err) {
        this.logger.error({ err, payoutId: claim.payoutId }, 'Payout check failed');
        // The lease expires and the case is claimed again; the provider is read-only here.
      }
    }
    return checked;
  }

  // ── one check ──────────────────────────────────────────────────────────────────────────────

  /** Reads the provider for a claimed case, applies the answer and records the check. */
  async check(claim: ClaimedCase, now: Date = new Date()): Promise<CheckResult | 'DECIDED'> {
    const payout = await this.prisma.settlementPayout.findUniqueOrThrow({
      where: { id: claim.payoutId },
      select: { id: true, status: true, idempotencyKey: true, providerRef: true, marketId: true },
    });
    if (payout.status !== 'PROCESSING' && payout.status !== 'UNKNOWN') {
      await this.prisma.$transaction((tx) => this.resolve(tx, claim, 'PAYOUT_DECIDED', now));
      return 'DECIDED';
    }

    let outcome: PayoutProviderOutcome | undefined;
    let code: string | undefined;
    try {
      if (!this.adapter) throw new Error('NO_ADAPTER');
      const settings = await this.settingsFor(payout.marketId);
      outcome = await withDeadline(
        this.adapter.status({
          payoutId: payout.id,
          idempotencyKey: payout.idempotencyKey,
          providerRef: payout.providerRef ?? undefined,
        }),
        settings.providerTimeoutSeconds,
      );
    } catch {
      code = 'READ_FAILED';
    }

    return this.prisma.$transaction(
      async (tx) => {
        let applied = 'IGNORED';
        if (outcome && outcome.kind !== 'NOT_FOUND') {
          applied = await this.provider.applyOutcome(tx, payout.id, outcome, 'STATUS', now);
        }
        const result: CheckResult = outcome ? resultOf(outcome, applied) : 'ERROR';
        await tx.settlementPayoutCaseCheck.create({
          data: { caseId: claim.id, result, code: code ?? null, checkedAt: now },
        });
        const current = await tx.settlementPayoutCase.findUniqueOrThrow({
          where: { id: claim.id },
          select: { status: true, checks: true, createdAt: true, escalatedAt: true },
        });
        // A decided payout closed its own cases: only the check row remains.
        if (current.status === 'OPEN') {
          const settings = await this.settingsFor(payout.marketId, tx);
          const checks = current.checks + 1;
          // Only the holder of the lease writes back; a lost lease means someone else owns the case.
          await tx.settlementPayoutCase.updateMany({
            where: { id: claim.id, leaseToken: claim.token },
            data: {
              checks,
              leaseUntil: null,
              leaseToken: null,
              nextCheckAt: new Date(
                now.getTime() + nextCheckDelaySeconds(checks, settings, Math.random()) * 1000,
              ),
            },
          });
          if (
            !current.escalatedAt &&
            shouldEscalate(checks, (now.getTime() - current.createdAt.getTime()) / 1000, settings)
          ) {
            await this.escalate(tx, claim.id, payout.id, now);
          }
        }
        return result;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  private async resolve(
    tx: TransactionClient,
    claim: ClaimedCase,
    resolution: string,
    now: Date,
  ): Promise<void> {
    await tx.settlementPayoutCase.updateMany({
      where: { id: claim.id, status: 'OPEN' },
      data: { status: 'RESOLVED', resolution, resolvedAt: now, leaseUntil: null, leaseToken: null },
    });
  }

  // ── a person's rights: recheck, and "not found" with four eyes ─────────────────────────────

  /**
   * Asks the worker to read the provider now: the case becomes due. The provider is never read
   * inside this request's transaction.
   */
  async recheck(
    tx: TransactionClient,
    input: { payoutId: string },
    actor: Actor,
    now: Date = new Date(),
  ): Promise<void> {
    const payout = await tx.settlementPayout.findUnique({
      where: { id: input.payoutId },
      select: { id: true, status: true, method: true, marketId: true },
    });
    if (!payout) throw new DomainError('NOT_FOUND', 'PAYOUT_NOT_FOUND', 'Payout not found.');
    if (payout.method !== 'PROVIDER') {
      throw invalid('PAYOUT_NOT_PROVIDER', 'Only a provider payout is read from a provider.');
    }
    if (payout.status !== 'PROCESSING' && payout.status !== 'UNKNOWN') {
      throw wrongState('Only a sent payout can be rechecked.');
    }
    const due = await tx.settlementPayoutCase.updateMany({
      where: { payoutId: payout.id, status: 'OPEN', kind: { in: [...CHECKABLE] } },
      data: { nextCheckAt: now },
    });
    if (due.count === 0) {
      await this.provider.openCheckCase(
        tx,
        payout,
        payout.status === 'UNKNOWN' ? 'UNKNOWN_OUTCOME' : 'PROCESSING_STALE',
        new Date(now.getTime() - 1000),
      );
      await tx.settlementPayoutCase.updateMany({
        where: { payoutId: payout.id, status: 'OPEN', kind: { in: [...CHECKABLE] } },
        data: { nextCheckAt: now },
      });
    }
    await this.payouts.record(tx, actor, payout.id, 'settlement.payout_recheck_requested');
  }

  /** The recorded checks of every checkable case of the payout, oldest first. */
  private async checksOf(tx: TransactionClient, payoutId: string): Promise<RecordedCheck[]> {
    const rows = await tx.settlementPayoutCaseCheck.findMany({
      where: { case: { payoutId } },
      orderBy: [{ checkedAt: 'asc' }, { id: 'asc' }],
      select: { result: true, checkedAt: true },
    });
    return rows.map((r) => ({ result: r.result as CheckResult, at: r.checkedAt }));
  }

  private async assertNotFoundEvidence(
    tx: TransactionClient,
    payout: { id: string; marketId: string; providerCallAt: Date | null },
    now: Date,
  ): Promise<void> {
    if (!payout.providerCallAt) {
      throw invalid('PAYOUT_NOT_SENT', 'The provider was never called for this payout.');
    }
    const settings = await this.settingsFor(payout.marketId, tx);
    const refusal = notFoundRefusal(
      {
        ageSeconds: (now.getTime() - payout.providerCallAt.getTime()) / 1000,
        checks: await this.checksOf(tx, payout.id),
      },
      settings,
    );
    if (refusal) {
      throw invalid(
        refusal === 'PAYOUT_TOO_YOUNG' ? refusal : `PAYOUT_${refusal}`,
        refusal === 'PAYOUT_TOO_YOUNG'
          ? 'The payout is too recent to be recorded as not found.'
          : 'Not enough separate "not found" answers from the provider yet.',
      );
    }
  }

  /**
   * A proposal that the provider holds nothing for this payout, so it may be recorded as failed.
   * Needs the age, the spaced "not found" checks and (at approval) a different person.
   */
  async proposeNotFound(
    tx: TransactionClient,
    input: PayoutStep & { reason: string },
    actor: Actor,
    now: Date = new Date(),
  ): Promise<void> {
    const payout = await this.payouts.locked(tx, input.payoutId);
    this.assertLiveProvider(payout);
    this.payouts.assertVersion(payout, input);
    await this.assertNotFoundEvidence(tx, payout, now);
    const opened = await openPayoutCase(tx, {
      payoutId: payout.id,
      kind: 'NOT_FOUND_PROPOSED',
      proposedBy: actor.userId,
      proposedAt: now,
      evidenceReference: input.reason.trim().slice(0, 500) || undefined,
    });
    if (!opened) {
      throw new DomainError('CONFLICT', 'PAYOUT_PROPOSAL_EXISTS', 'A proposal is open already.');
    }
    await this.payouts.record(tx, actor, payout.id, 'settlement.payout_not_found_proposed');
  }

  /** A different person approves: the payout fails, the reservation is released. */
  async approveNotFound(
    tx: TransactionClient,
    input: PayoutStep,
    actor: Actor,
    now: Date = new Date(),
  ): Promise<void> {
    const payout = await this.payouts.locked(tx, input.payoutId);
    this.assertLiveProvider(payout);
    this.payouts.assertVersion(payout, input);
    const proposal = await tx.settlementPayoutCase.findFirst({
      where: { payoutId: payout.id, kind: 'NOT_FOUND_PROPOSED', status: 'OPEN' },
    });
    if (!proposal?.proposedBy) {
      throw new DomainError('NOT_FOUND', 'PAYOUT_PROPOSAL_NOT_FOUND', 'There is no open proposal.');
    }
    if (proposal.proposedBy === actor.userId || payout.executedBy === actor.userId) {
      throw fourEyesRequired('A person other than the proposer and the sender must approve this.');
    }
    // The evidence must still stand: any later answer other than "not found" breaks it.
    await this.assertNotFoundEvidence(tx, payout, now);
    await tx.settlementPayoutCase.update({
      where: { id: proposal.id },
      data: { approvedBy: actor.userId },
    });
    await this.payouts.failFromProvider(tx, payout, 'NOT_FOUND_AT_PROVIDER', actor);
  }

  private assertLiveProvider(payout: { method: string; status: string }): void {
    if (payout.method !== 'PROVIDER') {
      throw invalid('PAYOUT_NOT_PROVIDER', 'Only a provider payout is read from a provider.');
    }
    if (payout.status !== 'PROCESSING' && payout.status !== 'UNKNOWN') {
      throw wrongState('Only a sent payout with an unclear outcome can be recorded as not found.');
    }
  }
}
