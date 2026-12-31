import { Inject, Injectable, Optional } from '@nestjs/common';
import { PinoLogger } from 'nestjs-pino';
import { DomainError } from '../../../common/errors/domain-error.js';
import { keyRing } from '../../../common/security/key-rings.js';
import { decryptSecret } from '../../../common/security/secret-box.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutgoingMoneyGate } from '../../outgoing-money/outgoing-money.public.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import {
  canSendPayouts,
  type PayoutProviderOutcome,
  sanitizeProviderText,
} from '../domain/payout-provider.js';
import { openPayoutCase } from './payout-cases.js';
import { boundedProviderCall } from './payout-provider-call.js';
import type { ConfiguredPayoutProvider } from './payout-provider.token.js';
import { PAYOUT_PROVIDER } from './payout-provider.token.js';
import {
  type LockedPayout,
  PAYOUT_EVENTS,
  PayoutService,
  type PayoutStep,
  type StepResult,
} from './payout.service.js';
import { type Actor, assertPayoutsEnabled, fourEyesRequired } from './settlement-actor.js';
import { countInconclusiveLookup } from '../../../platform/observability/lookup-metrics.js';

/** Where an outcome came from; the answer is applied the same way whichever it is. */
export type OutcomeSource = 'EXECUTE' | 'STATUS' | 'WEBHOOK';
export type ApplyResult = 'APPLIED' | 'IGNORED' | 'CASE_OPENED';

const invalid = (code: string, message: string) => new DomainError('RULE_VIOLATION', code, message);
const wrongState = (message: string) => new DomainError('CONFLICT', 'PAYOUT_STATE', message);

/**
 * Provider payouts (settlement-lifecycle §5.2): the request that writes `payout.execute_requested`,
 * the worker's provider call (always OUTSIDE a database transaction, always under `payout:<id>`),
 * and the one function that applies what a provider says, whether from the call, a status read or
 * a webhook. It never guesses: UNKNOWN keeps the reservation, a contradiction opens a case, and
 * money is posted only for a SUCCEEDED answer that matches the payout.
 */
@Injectable()
export class PayoutProviderService {
  /** Test hook: runs right after the provider answered, before the outcome is committed. */
  afterProviderCall: ((payoutId: string) => Promise<void>) | undefined;
  /** Test hook: runs after the call mark is committed, before the provider is called. */
  beforeProviderCall: ((payoutId: string) => Promise<void>) | undefined;

  constructor(
    private readonly prisma: PrismaService,
    private readonly payouts: PayoutService,
    private readonly policies: PolicyResolver,
    private readonly gate: OutgoingMoneyGate,
    private readonly logger: PinoLogger,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly provider: ConfiguredPayoutProvider = null,
  ) {
    this.logger.setContext(PayoutProviderService.name);
  }

  /** Payouts whose lookup failure this process has already logged: once, not once per sweep. */
  private readonly unconfirmed = new Set<string>();

  /**
   * APPROVED → PROCESSING for a PROVIDER payout, with `payout.execute_requested` written in the
   * same transaction. The terms and the verified destination are re-checked first (X7).
   */
  async requestExecution(
    tx: TransactionClient,
    input: PayoutStep,
    actor: Actor,
  ): Promise<StepResult> {
    assertPayoutsEnabled(this.env);
    const payout = await this.payouts.locked(tx, input.payoutId);
    if (payout.status !== 'APPROVED') throw wrongState('Only an approved payout can be sent.');
    if (payout.method !== 'PROVIDER') {
      throw invalid('PAYOUT_NOT_PROVIDER', 'Only a provider payout is executed by the system.');
    }
    if (this.env.NODE_ENV === 'production' || !this.provider || !canSendPayouts(this.provider)) {
      throw invalid(
        'PAYOUT_PROVIDER_NOT_AVAILABLE',
        'Provider payouts are not available in this environment.',
      );
    }
    this.payouts.assertVersion(payout, input);
    await this.payouts.assertDestinationNotReturned(tx, payout);
    await this.payouts.assertWaited(tx, payout);
    if (await this.payouts.cancelIfChanged(tx, payout, actor)) return { materialChange: true };
    await this.payouts.move(tx, payout.id, {
      status: 'PROCESSING',
      executedBy: actor.userId,
      processingAt: new Date(),
      providerKey: this.provider.key,
    });
    await this.payouts.event(tx, PAYOUT_EVENTS.EXECUTE_REQUESTED, payout.id);
    await this.payouts.record(tx, actor, payout.id, 'settlement.payout_execute_requested');
    return { materialChange: false };
  }

  /**
   * A payout that is PROCESSING but whose provider call was never marked (its execute message was
   * lost or dead-lettered) is cancelled by a person other than the sender; nothing can be in flight.
   */
  async cancelUnsent(
    tx: TransactionClient,
    input: PayoutStep & { reason: string },
    actor: Actor,
  ): Promise<void> {
    assertPayoutsEnabled(this.env);
    const reason = input.reason.trim();
    if (reason.length < 3 || reason.length > 500) {
      throw invalid('REASON_REQUIRED', 'Give a reason of 3 to 500 characters.');
    }
    const payout = await this.payouts.locked(tx, input.payoutId);
    if (payout.method !== 'PROVIDER') {
      throw invalid('PAYOUT_NOT_PROVIDER', 'Only a provider payout is executed by the system.');
    }
    if (payout.status !== 'PROCESSING')
      throw wrongState('Only a payout being sent can be cancelled.');
    this.payouts.assertVersion(payout, input);
    if (payout.providerCallAt || payout.providerRef) {
      throw invalid(
        'PAYOUT_CALL_STARTED',
        'The provider was called for this payout: it is reconciled, not cancelled.',
      );
    }
    if (payout.executedBy === actor.userId) {
      throw fourEyesRequired('A person other than the sender cancels this payout.');
    }
    await this.payouts.release(tx, payout, 'CANCELLED', actor, reason, 'UNSENT_CANCELLED');
  }

  /**
   * The `settlement.payout-execute` handler's work. Nothing that might be a repeat is sent before
   * the provider was asked (ADR-0043): it is always looked up by our key first, outside any
   * transaction. What it holds is applied without a call. Only on NOT_FOUND does a transaction
   * re-check the terms, mark the provider call (so a payout that was ever sent is never cancelled,
   * only reconciled) and commit; the call follows with the same key and its answer is applied.
   * `UNCONFIRMED` is held too: the provider could not say.
   */
  async execute(
    payoutId: string,
  ): Promise<'CALLED' | 'FOUND' | 'SKIPPED' | 'CANCELLED' | 'HELD' | 'UNCONFIRMED'> {
    const adapter = this.provider;
    // No adapter: nothing is marked and nothing is sent. Throw so the delivery is retried.
    if (!adapter || !canSendPayouts(adapter)) throw new Error('PAYOUT_PROVIDER_ADAPTER_MISSING');
    let prepared = await this.inTransaction((tx) => this.prepareCall(tx, payoutId));
    if (prepared.kind === 'CHECK') {
      const { version, recall, idempotencyKey, timeoutSeconds } = prepared;
      const found = await boundedProviderCall(
        () => adapter.status({ payoutId, idempotencyKey }),
        timeoutSeconds,
      );
      switch (found.kind) {
        case 'ACCEPTED':
        case 'SUCCEEDED':
        case 'FAILED':
        case 'RETURNED':
          this.unconfirmed.delete(payoutId);
          return this.inTransaction((tx) => this.recordFound(tx, payoutId, version, found));
        case 'NOT_FOUND':
          this.unconfirmed.delete(payoutId);
          break;
        default:
          await this.inTransaction((tx) => this.holdUnconfirmed(tx, payoutId));
          this.logUnconfirmed(payoutId, found.kind === 'UNKNOWN' ? found.code : found.kind);
          return 'UNCONFIRMED';
      }
      // Gate, state and terms again: the lookup ran outside any transaction.
      prepared = await this.inTransaction((tx) =>
        this.prepareCall(tx, payoutId, { version, recall }),
      );
    }
    if (prepared.kind === 'CHECK') throw new Error('PAYOUT_CHECK_REPEATED');
    if (prepared.kind !== 'CALL') return prepared.kind === 'SKIP' ? 'SKIPPED' : prepared.kind;
    if (this.beforeProviderCall) await this.beforeProviderCall(payoutId);
    let outcome: PayoutProviderOutcome;
    if (prepared.destinationChanged) {
      // The call was marked earlier and the destination is no longer verified: do not send again.
      outcome = { kind: 'UNKNOWN', code: 'DESTINATION_CHANGED_AFTER_CALL' };
    } else {
      outcome = await boundedProviderCall(
        () => adapter.initiate(prepared.request),
        prepared.timeoutSeconds,
      );
      // A decline on a repeated call proves nothing: the first call may have been accepted.
      if (outcome.kind === 'DECLINED' && prepared.recall) {
        outcome = { kind: 'UNKNOWN', code: 'DECLINED_ON_RECALL' };
      }
    }
    if (this.afterProviderCall) await this.afterProviderCall(payoutId);
    await this.inTransaction((tx) => this.applyOutcome(tx, payoutId, outcome, 'EXECUTE'));
    return 'CALLED';
  }

  private inTransaction<T>(run: (tx: TransactionClient) => Promise<T>): Promise<T> {
    return this.prisma.$transaction(run, { maxWait: 10_000, timeout: 60_000 });
  }

  /**
   * The provider already holds this payout: it is marked as sent, recorded as found, and its
   * answer applied, without a call. It moves no money. The terms are not re-checked, as for a
   * repeated call: what the provider holds cannot be cancelled here.
   */
  private async recordFound(
    tx: TransactionClient,
    payoutId: string,
    version: number,
    found: PayoutProviderOutcome,
  ): Promise<'FOUND' | 'SKIPPED'> {
    const payout = await this.payouts.locked(tx, payoutId);
    if (payout.status !== 'PROCESSING' || payout.providerRef || payout.version !== version) {
      return 'SKIPPED';
    }
    if (!payout.providerCallAt) {
      await this.payouts.move(tx, payout.id, { providerCallAt: new Date() });
    }
    await this.payouts.record(tx, null, payout.id, 'settlement.payout_found_at_provider', {
      outcome: found.kind,
    });
    await this.applyOutcome(tx, payoutId, found, 'STATUS');
    return 'FOUND';
  }

  /**
   * The provider could not say. A payout never sent joins the held sends, not to be queued again
   * before the next reconciliation interval. One already marked is left to reconciliation.
   */
  private async holdUnconfirmed(tx: TransactionClient, payoutId: string): Promise<void> {
    const payout = await this.payouts.locked(tx, payoutId);
    if (payout.status !== 'PROCESSING' || payout.providerCallAt || payout.providerRef) return;
    const settings = await this.policies.require(
      'settlement.reconciliation',
      { marketId: payout.marketId },
      tx,
    );
    await this.holdSend(tx, payout.id, settings.sweepSeconds);
  }

  /** `held_at` is the database time from which the send may be queued again. */
  private async holdSend(tx: TransactionClient, payoutId: string, delaySeconds: number) {
    await tx.$executeRaw`
      INSERT INTO settlement_payout_held_sends AS h (payout_id, held_at)
      VALUES (${payoutId}::uuid, now() + make_interval(secs => ${delaySeconds}::double precision))
      ON CONFLICT (payout_id) DO UPDATE SET held_at = GREATEST(h.held_at, EXCLUDED.held_at)`;
  }

  private logUnconfirmed(payoutId: string, reason: string): void {
    countInconclusiveLookup('payout');
    if (this.unconfirmed.has(payoutId)) return;
    if (this.unconfirmed.size >= 10_000) this.unconfirmed.clear();
    this.unconfirmed.add(payoutId);
    this.logger.warn(
      { payoutId, code: 'PAYOUT_LOOKUP_INCONCLUSIVE', reason: reason.slice(0, 64) },
      'Payout held: the provider could not say whether it already holds it',
    );
  }

  private async prepareCall(
    tx: TransactionClient,
    payoutId: string,
    checked?: { version: number; recall: boolean },
  ) {
    const payout = await this.payouts.locked(tx, payoutId);
    if (payout.method !== 'PROVIDER' || payout.status !== 'PROCESSING' || payout.providerRef) {
      return { kind: 'SKIP' as const };
    }
    const recall = Boolean(payout.providerCallAt);
    // After a lookup: anything that changed meanwhile means another worker has this payout.
    if (checked && (payout.version !== checked.version || recall !== checked.recall)) {
      return { kind: 'SKIP' as const };
    }
    const destination = await tx.payoutDestination.findUniqueOrThrow({
      where: { id: payout.destinationId },
      select: { id: true, version: true, encryptedDetails: true, status: true },
    });
    const settings = await this.policies.require(
      'settlement.reconciliation',
      { marketId: payout.marketId },
      tx,
    );
    const destinationChanged = recall && destination.status !== 'VERIFIED';
    // Outgoing money is held (ADR-0043): nothing is marked as sent and nothing is sent. A payout
    // never sent is queued again after the release; one already sent is left to reconciliation.
    // (A changed destination makes no call, so its UNKNOWN is recorded even while held.)
    if (!destinationChanged && !(await this.gate.allows(tx))) {
      if (!recall) await this.holdSend(tx, payout.id, 0);
      return { kind: 'HELD' as const };
    }
    if (!destinationChanged && !checked) {
      return {
        kind: 'CHECK' as const,
        recall,
        version: payout.version,
        idempotencyKey: payout.idempotencyKey,
        timeoutSeconds: settings.providerTimeoutSeconds,
      };
    }
    // Nothing was ever sent and the provider holds nothing: a changed destination cancels the
    // payout (X7, §5.1). Never before the lookup: it may have been paid before a restore.
    if (!recall && (await this.payouts.cancelIfChanged(tx, payout, null))) {
      return { kind: 'CANCELLED' as const };
    }
    // A waiting time raised after the request (D-074l): a payout never sent is held until then.
    if (!recall) {
      const until = await this.payouts.waitingUntil(tx, payout);
      if (until) {
        await this.holdSend(tx, payout.id, Math.ceil((until.getTime() - Date.now()) / 1000));
        return { kind: 'HELD' as const };
      }
    }
    const ring = keyRing(this.env, 'payout-details');
    if (!ring) throw new Error('PAYOUT_DETAILS_KEY_MISSING');
    const details = JSON.parse(decryptSecret(ring, destination.encryptedDetails)) as Record<
      string,
      string
    >;
    if (!recall) await this.payouts.move(tx, payout.id, { providerCallAt: new Date() });
    return {
      kind: 'CALL' as const,
      recall,
      destinationChanged,
      timeoutSeconds: settings.providerTimeoutSeconds,
      request: {
        payoutId: payout.id,
        idempotencyKey: payout.idempotencyKey,
        marketId: payout.marketId,
        money: { amountMinor: payout.amountMinor, currency: payout.currency },
        destination: { destinationId: destination.id, version: destination.version, details },
      },
    };
  }

  /**
   * Queues again, once the hold is released, the payouts whose send it stopped. Only those never
   * marked as sent: a later call of a marked payout could fall outside the provider's key window.
   */
  async requeueHeld(limit = 100): Promise<number> {
    if ((await this.gate.peek()).causes.length > 0) return 0;
    return this.prisma.$transaction(async (tx) => {
      const held = await tx.$queryRaw<{ id: string; waiting: boolean }[]>`
        SELECT h.payout_id::text AS id,
               (p.status = 'PROCESSING' AND p.provider_call_at IS NULL) AS waiting
          FROM settlement_payout_held_sends h JOIN settlement_payouts p ON p.id = h.payout_id
         WHERE h.held_at <= now()
         ORDER BY h.held_at LIMIT ${limit} FOR UPDATE OF h SKIP LOCKED`;
      let queued = 0;
      for (const row of held) {
        if (row.waiting) {
          await this.payouts.event(tx, PAYOUT_EVENTS.EXECUTE_REQUESTED, row.id);
          queued += 1;
        }
        await tx.settlementPayoutHeldSend.delete({ where: { payoutId: row.id } });
      }
      return queued;
    });
  }

  /**
   * Applies what the provider said to a payout, under the §7.1 locks. Idempotent: a duplicate or
   * late answer changes nothing. The provider's answer can only move a payout forward; one that
   * contradicts what is already decided opens a case and leaves the books alone.
   */
  async applyOutcome(
    tx: TransactionClient,
    payoutId: string,
    answer: PayoutProviderOutcome,
    source: OutcomeSource,
    now: Date = new Date(),
  ): Promise<ApplyResult> {
    // A reference is stored and shown: only a short printable one is kept.
    const outcome: PayoutProviderOutcome =
      'providerRef' in answer && answer.providerRef
        ? { ...answer, providerRef: sanitizeProviderText(answer.providerRef) }
        : answer;
    const payout = await this.payouts.locked(tx, payoutId);
    if (payout.method !== 'PROVIDER') return 'IGNORED';
    const live = payout.status === 'PROCESSING' || payout.status === 'UNKNOWN';
    const decided = !live && payout.status !== 'APPROVED' && payout.status !== 'PREPARED';

    switch (outcome.kind) {
      case 'ACCEPTED': {
        if (
          (payout.status === 'FAILED' || payout.status === 'CANCELLED') &&
          payout.providerCallAt
        ) {
          // The provider holds a payout that was released: money may be in flight. A person looks.
          return this.contradiction(tx, payout, 'The provider accepted a released payout.', now);
        }
        if (!live) return 'IGNORED';
        return this.accepted(tx, payout, outcome.providerRef, now);
      }
      case 'SUCCEEDED': {
        if (decided) return this.lateSuccess(tx, payout, outcome);
        if (!live) return 'IGNORED';
        if (this.refMismatch(payout, outcome.providerRef)) {
          return this.contradiction(tx, payout, 'The provider reference differs.', now);
        }
        if (outcome.amountMinor !== payout.amountMinor || outcome.currency !== payout.currency) {
          const opened = await openPayoutCase(tx, {
            payoutId: payout.id,
            kind: 'AMOUNT_MISMATCH',
            observedAmountMinor: outcome.amountMinor,
            observedCurrency: outcome.currency,
          });
          if (!opened) return 'IGNORED';
          await this.bindRef(tx, payout, outcome.providerRef);
          await this.payouts.record(tx, null, payout.id, 'settlement.payout_amount_mismatch', {
            observedAmountMinor: outcome.amountMinor.toString(),
          });
          return 'CASE_OPENED';
        }
        // An unusable fee never blocks the payment: it is left out and a person is told.
        const feeUsable =
          outcome.feeMinor !== undefined &&
          outcome.feeMinor > 0n &&
          outcome.feeMinor <= payout.amountMinor;
        await this.payouts.settle(tx, payout, {
          confirmedBy: null,
          providerRef: payout.providerRef ? undefined : outcome.providerRef,
          fee:
            feeUsable && outcome.feeMinor
              ? { amountMinor: outcome.feeMinor, reference: `provider:${outcome.providerRef}` }
              : undefined,
          actor: null,
        });
        if (outcome.feeMinor !== undefined && outcome.feeMinor !== 0n && !feeUsable) {
          await openPayoutCase(tx, {
            payoutId: payout.id,
            kind: 'CONTRADICTORY_EVIDENCE',
            evidenceReference: 'The provider reported a fee that cannot be posted.',
          });
        }
        return 'APPLIED';
      }
      case 'FAILED': {
        if (payout.status === 'SUCCEEDED' || payout.status === 'RETURNED') {
          return this.contradiction(
            tx,
            payout,
            'The provider reports a failure after success.',
            now,
          );
        }
        if (!live) return 'IGNORED';
        if (this.refMismatch(payout, outcome.providerRef)) {
          return this.contradiction(tx, payout, 'The provider reference differs.', now);
        }
        await this.payouts.failFromProvider(
          tx,
          payout,
          sanitizeProviderText(outcome.code),
          null,
          payout.providerRef ? undefined : outcome.providerRef,
        );
        return 'APPLIED';
      }
      case 'DECLINED': {
        // Only the initiate call can decline, and only before the provider accepted anything.
        if (source !== 'EXECUTE' || !live || payout.providerRef) return 'IGNORED';
        await this.payouts.failFromProvider(tx, payout, sanitizeProviderText(outcome.code), null);
        return 'APPLIED';
      }
      case 'RETURNED': {
        if (payout.status === 'RETURNED') return 'IGNORED';
        if (payout.status !== 'SUCCEEDED') {
          return this.contradiction(
            tx,
            payout,
            'The provider reports a return before success.',
            now,
          );
        }
        const opened = await openPayoutCase(tx, { payoutId: payout.id, kind: 'RETURN_REPORTED' });
        return opened ? 'CASE_OPENED' : 'IGNORED';
      }
      case 'UNKNOWN': {
        if (payout.status !== 'PROCESSING') return 'IGNORED';
        if (this.refMismatch(payout, outcome.providerRef)) {
          return this.contradiction(tx, payout, 'The provider reference differs.', now);
        }
        await this.payouts.markUnknown(
          tx,
          payout,
          null,
          payout.providerRef || !payout.providerCallAt ? undefined : outcome.providerRef,
        );
        await this.openCheckCase(tx, payout, 'UNKNOWN_OUTCOME', now);
        return 'APPLIED';
      }
      case 'NOT_FOUND':
      case 'UNSUPPORTED':
        return 'IGNORED';
    }
  }

  private async accepted(
    tx: TransactionClient,
    payout: LockedPayout,
    providerRef: string,
    now: Date,
  ): Promise<ApplyResult> {
    if (this.refMismatch(payout, providerRef)) {
      return this.contradiction(tx, payout, 'The provider reference differs.', now);
    }
    if (payout.status === 'UNKNOWN') {
      // The provider holds it and has not finished: back to PROCESSING, reservation untouched.
      await this.payouts.move(tx, payout.id, {
        status: 'PROCESSING',
        providerRef: payout.providerRef ? undefined : providerRef,
      });
      await this.payouts.finish(tx, payout);
      await this.payouts.record(tx, null, payout.id, 'settlement.payout_provider_pending');
      return 'APPLIED';
    }
    if (payout.providerRef) return 'IGNORED';
    await this.bindRef(tx, payout, providerRef);
    return 'APPLIED';
  }

  /** A paid answer for a payout that was decided without payment: books stay, a person is told. */
  private async lateSuccess(
    tx: TransactionClient,
    payout: LockedPayout,
    outcome: Extract<PayoutProviderOutcome, { kind: 'SUCCEEDED' }>,
  ): Promise<ApplyResult> {
    if (payout.status === 'SUCCEEDED' || payout.status === 'RETURNED') {
      if (outcome.amountMinor === payout.amountMinor && outcome.currency === payout.currency) {
        return 'IGNORED'; // a duplicate or late repeat
      }
    }
    const opened = await openPayoutCase(tx, {
      payoutId: payout.id,
      kind: 'CONTRADICTORY_EVIDENCE',
      observedAmountMinor: outcome.amountMinor,
      observedCurrency: outcome.currency,
    });
    if (opened) {
      await this.payouts.record(tx, null, payout.id, 'settlement.payout_contradictory_evidence', {
        status: payout.status,
      });
    }
    return opened ? 'CASE_OPENED' : 'IGNORED';
  }

  private async contradiction(
    tx: TransactionClient,
    payout: LockedPayout,
    note: string,
    _now: Date,
  ): Promise<ApplyResult> {
    const opened = await openPayoutCase(tx, {
      payoutId: payout.id,
      kind: 'CONTRADICTORY_EVIDENCE',
      evidenceReference: note,
    });
    if (opened) {
      await this.payouts.record(tx, null, payout.id, 'settlement.payout_contradictory_evidence', {
        status: payout.status,
      });
    }
    return opened ? 'CASE_OPENED' : 'IGNORED';
  }

  private refMismatch(payout: LockedPayout, providerRef: string | undefined): boolean {
    return Boolean(payout.providerRef && providerRef && payout.providerRef !== providerRef);
  }

  /** Stores the provider's reference once; it never changes afterwards (DB guard). */
  private async bindRef(tx: TransactionClient, payout: LockedPayout, providerRef: string) {
    if (payout.providerRef || !payout.providerCallAt) return;
    await this.payouts.move(tx, payout.id, { providerRef });
  }

  /** A checkable case for the reconciliation job, first look after the policy's first delay. */
  async openCheckCase(
    tx: TransactionClient,
    payout: Pick<LockedPayout, 'id' | 'marketId'>,
    kind: 'UNKNOWN_OUTCOME' | 'PROCESSING_STALE',
    now: Date,
  ): Promise<boolean> {
    const settings = await this.policies.require(
      'settlement.reconciliation',
      { marketId: payout.marketId },
      tx,
    );
    return openPayoutCase(tx, {
      payoutId: payout.id,
      kind,
      nextCheckAt: new Date(now.getTime() + settings.firstDelaySeconds * 1000),
    });
  }
}
