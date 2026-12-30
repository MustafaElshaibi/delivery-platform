import { Inject, Injectable, Optional } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { orderedUuids } from '../../../common/ids/ordered-uuid.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { PostingService } from '../../ledger/ledger.public.js';
import {
  approvalHash,
  MAX_ALLOCATIONS,
  PAYABLE_STATEMENT_STATUSES,
  type PayoutMethod,
} from '../domain/payout.js';
import type { PartyType, StatementStatus, Stream } from '../domain/statement.js';
import type { ConfiguredPayoutProvider } from './payout-provider.token.js';
import { canSendPayouts } from '../domain/payout-provider.js';
import { PAYOUT_PROVIDER } from './payout-provider.token.js';
import { PayoutWaiting, waitingRefusal } from './payout-waiting.service.js';
import { SCHEDULE_POLICIES } from './run-scheduling.service.js';
import { type Actor, assertPayoutsEnabled, fourEyesRequired } from './settlement-actor.js';
import { lockParty, lockStatements, reasonOf, statementNotFound } from './statement-lock.js';
import { rederiveStatements } from './statement-status.js';

export const PAYOUT_EVENTS = {
  PREPARED: 'payout.prepared',
  APPROVED: 'payout.approved',
  SUCCEEDED: 'payout.succeeded',
  FAILED: 'payout.failed',
  UNKNOWN: 'payout.unknown',
  RETURNED: 'payout.returned',
  EXECUTE_REQUESTED: 'payout.execute_requested',
} as const;

const POSTING_RULE: Record<PayoutMethod, string> = {
  BANK_TRANSFER: 'payout.settled.bank',
  CASH: 'payout.settled.cash',
  PROVIDER: 'payout.settled.provider',
};
const FEE_RULE = 'payout.fee.platform';

/** The payout as every transition reads it: after the §7.1 locks, with its allocations. */
export type LockedPayout = Awaited<ReturnType<PayoutService['locked']>>;

/** What a SUCCEEDED transition records, whoever decided it (a person, the provider, a webhook). */
export interface SettleInput {
  /** The confirming person; null when the provider's own evidence decided. */
  confirmedBy: string | null;
  evidenceReference?: string;
  providerRef?: string;
  /** A confirmed fee, posted as N14 in the same transaction (D-041). */
  fee?: { amountMinor: bigint; reference: string; confirmedBy?: string };
  /** Who is told in the audit trail; null is the system. */
  actor: Actor | null;
}

export interface Allocation {
  statementId: string;
  amountMinor: bigint;
}

export interface PreparePayoutInput {
  partyType: PartyType;
  partyId: string;
  marketId: string;
  method: PayoutMethod;
  destinationId: string;
  /** Explicit allocations, or `amountMinor` to allocate oldest first. Exactly one of the two. */
  allocations?: Allocation[];
  amountMinor?: bigint;
  /** The failed or cancelled payout this one replaces. */
  retryOfPayoutId?: string;
}

export interface PayoutStep {
  payoutId: string;
  expectedVersion: number;
}

export interface OutcomeInput extends PayoutStep {
  /** A bank reference or statement line, or the number of a signed cash receipt. */
  evidenceReference: string;
}

/** A step that found the terms changed: it cancelled the payout, and the caller must report it. */
export interface StepResult {
  materialChange: boolean;
}

const notFound = () => new DomainError('NOT_FOUND', 'PAYOUT_NOT_FOUND', 'Payout not found.');

const invalid = (code: string, message: string) => new DomainError('RULE_VIOLATION', code, message);

const wrongState = (message: string) => new DomainError('CONFLICT', 'PAYOUT_STATE', message);

function textOf(value: string, field: string): string {
  const text = value.trim();
  if (text.length < 3 || text.length > 200) {
    throw new DomainError('INVALID_INPUT', 'PAYOUT_EVIDENCE_REQUIRED', 'A reference is required.', [
      { field, issue: '3–200 characters' },
    ]);
  }
  return text;
}

const reverificationRequired = () =>
  invalid(
    'PAYOUT_DESTINATION_REVERIFICATION_REQUIRED',
    'A payout to this account was returned by the bank: verify the destination again first.',
  );

/**
 * The manual payout state machine (settlement-lifecycle §5). Every transition runs in the caller's
 * transaction and locks in the §7.1 order: the party, its allocated statements by id, the payout,
 * the destination, ledger inserts last. Money is posted only when a second person confirms it.
 */
@Injectable()
export class PayoutService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly posting: PostingService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
    private readonly waiting: PayoutWaiting,
    @Inject(APP_ENV) private readonly env: AppEnv,
    @Optional() @Inject(PAYOUT_PROVIDER) private readonly provider: ConfiguredPayoutProvider = null,
  ) {}

  /** A proposal: locks the statements and reserves the amount on them. */
  async prepare(tx: TransactionClient, input: PreparePayoutInput, actor: Actor): Promise<string> {
    const market = await tx.market.findUnique({
      where: { id: input.marketId },
      select: { currencyCode: true, cashRoundingMinor: true },
    });
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    const policy = await this.policies.require(
      'settlement.payouts',
      { marketId: input.marketId },
      tx,
    );
    if (!policy.methods.includes(input.method)) {
      throw invalid('PAYOUT_METHOD_NOT_ENABLED', 'This payout method is not enabled.');
    }
    // §8.3: no provider payout in production, and none without a configured provider (D-041).
    if (
      input.method === 'PROVIDER' &&
      (this.env.NODE_ENV === 'production' || !this.provider || !canSendPayouts(this.provider))
    ) {
      throw invalid(
        'PAYOUT_PROVIDER_NOT_AVAILABLE',
        'Provider payouts are not available in this environment.',
      );
    }
    const stream: Stream = input.partyType === 'MERCHANT' ? 'MERCHANT' : 'COURIER_EARNINGS';
    await lockParty(tx, stream, input.partyId, input.marketId);
    const allocations = await this.allocate(tx, input, stream, market.currencyCode);
    const amountMinor = allocations.reduce((sum, a) => sum + a.amountMinor, 0n);

    if (input.method === 'CASH' && amountMinor % market.cashRoundingMinor !== 0n) {
      // D-043: the rest stays outstanding and is carried.
      throw invalid(
        'PAYOUT_CASH_INCREMENT',
        `A cash payout must be a multiple of ${market.cashRoundingMinor}.`,
      );
    }
    if (policy.maxSinglePayoutMinor && amountMinor > BigInt(policy.maxSinglePayoutMinor)) {
      throw invalid('PAYOUT_ABOVE_MAXIMUM', 'The amount is above the largest single payout.');
    }
    const schedule = await this.policies.get(
      SCHEDULE_POLICIES[stream],
      { marketId: input.marketId },
      tx,
    );
    if (schedule?.minimumPayoutMinor && amountMinor < BigInt(schedule.minimumPayoutMinor)) {
      throw invalid('PAYOUT_BELOW_MINIMUM', 'The amount is below the minimum payout.');
    }

    const destination = await this.destination(tx, input.destinationId);
    if (
      destination?.status === 'REVERIFICATION_REQUIRED' &&
      destination.partyType === input.partyType &&
      destination.partyId === input.partyId &&
      destination.marketId === input.marketId
    ) {
      throw reverificationRequired();
    }
    if (
      !destination ||
      destination.status !== 'VERIFIED' ||
      destination.partyType !== input.partyType ||
      destination.partyId !== input.partyId ||
      destination.marketId !== input.marketId ||
      destination.currency !== market.currencyCode ||
      destination.method !== input.method
    ) {
      throw invalid(
        'PAYOUT_DESTINATION_NOT_VERIFIED',
        'A verified destination of this party, market and method is required.',
      );
    }
    if (input.retryOfPayoutId) await this.assertRetryable(tx, input.retryOfPayoutId, input);

    const [payoutId] = orderedUuids(1) as [string];
    await tx.settlementPayout.create({
      data: {
        id: payoutId,
        partyType: input.partyType,
        partyId: input.partyId,
        marketId: input.marketId,
        currency: market.currencyCode,
        stream,
        amountMinor,
        method: input.method,
        destinationId: destination.id,
        destinationVersion: destination.version,
        approvalHash: approvalHash({
          payoutId,
          partyType: input.partyType,
          partyId: input.partyId,
          marketId: input.marketId,
          currency: market.currencyCode,
          method: input.method,
          amountMinor,
          allocations,
          destinationId: destination.id,
          destinationVersion: destination.version,
        }),
        preparedBy: actor.userId,
        expiresAt: new Date(Date.now() + policy.proposalExpiryHours * 3_600_000),
        idempotencyKey: `payout:${payoutId}`,
        retryOfPayoutId: input.retryOfPayoutId,
      },
      select: { id: true },
    });
    await tx.settlementPayoutAllocation.createMany({
      data: allocations.map((a) => ({ payoutId, ...a })),
    });
    await this.finish(tx, { allocations });
    await this.event(tx, PAYOUT_EVENTS.PREPARED, payoutId);
    await this.record(tx, actor, payoutId, 'settlement.payout_prepared', {
      amountMinor: amountMinor.toString(),
    });
    return payoutId;
  }

  /** PREPARED → APPROVED by a different person, with the terms re-checked. */
  async approve(
    tx: TransactionClient,
    input: PayoutStep & { expectedHash: string },
    actor: Actor,
  ): Promise<StepResult> {
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'PREPARED') throw wrongState('Only a prepared payout can be approved.');
    if (payout.preparedBy === actor.userId) {
      throw fourEyesRequired('A different person must approve this payout.');
    }
    this.assertVersion(payout, input);
    if (payout.approvalHash !== input.expectedHash) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_HASH_MISMATCH',
        'The payout terms differ from what was read.',
      );
    }
    if (payout.expiresAt <= new Date()) {
      throw new DomainError('CONFLICT', 'PAYOUT_EXPIRED', 'This proposal has expired.');
    }
    await this.assertDestinationNotReturned(tx, payout);
    await this.assertWaited(tx, payout);
    if (await this.cancelIfChanged(tx, payout, actor)) return { materialChange: true };
    await this.move(tx, payout.id, {
      status: 'APPROVED',
      approvedBy: actor.userId,
      approvedAt: new Date(),
    });
    await this.event(tx, PAYOUT_EVENTS.APPROVED, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_approved');
    return { materialChange: false };
  }

  /** PREPARED → REJECTED by a different person; the reservation is released. */
  async reject(
    tx: TransactionClient,
    input: PayoutStep & { reason: string },
    actor: Actor,
  ): Promise<void> {
    const reason = reasonOf(input.reason);
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'PREPARED') throw wrongState('Only a prepared payout can be rejected.');
    if (payout.preparedBy === actor.userId) {
      throw fourEyesRequired('A different person must reject this payout.');
    }
    this.assertVersion(payout, input);
    await this.release(tx, payout, 'REJECTED', actor, reason);
  }

  /**
   * PREPARED or APPROVED → CANCELLED; the reservation is released. Undoing an approval needs the
   * approval permission, which the caller states.
   */
  async cancel(
    tx: TransactionClient,
    input: PayoutStep & { reason: string },
    actor: Actor,
    mayCancelApproved: boolean,
  ): Promise<void> {
    const reason = reasonOf(input.reason);
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'PREPARED' && payout.status !== 'APPROVED') {
      throw wrongState('A payout that was sent cannot be cancelled.');
    }
    if (payout.status === 'APPROVED' && !mayCancelApproved) {
      throw new DomainError(
        'FORBIDDEN',
        'PAYOUT_CANCEL_NEEDS_APPROVER',
        'Cancelling an approved payout needs the approval permission.',
      );
    }
    this.assertVersion(payout, input);
    await this.release(tx, payout, 'CANCELLED', actor, reason);
  }

  /** APPROVED → PROCESSING: the executor records the transfer or handover as sent. */
  async markSent(
    tx: TransactionClient,
    input: PayoutStep & { externalReference: string },
    actor: Actor,
  ): Promise<StepResult> {
    assertPayoutsEnabled(this.env);
    const externalReference = textOf(input.externalReference, 'externalReference');
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'APPROVED') throw wrongState('Only an approved payout can be sent.');
    if (payout.method === 'PROVIDER') {
      throw invalid(
        'PAYOUT_USE_EXECUTE',
        'A provider payout is sent by the provider, not by hand.',
      );
    }
    this.assertVersion(payout, input);
    await this.assertDestinationNotReturned(tx, payout);
    await this.assertWaited(tx, payout);
    if (await this.cancelIfChanged(tx, payout, actor)) return { materialChange: true };
    await this.move(tx, payout.id, {
      status: 'PROCESSING',
      executedBy: actor.userId,
      processingAt: new Date(),
      externalReference,
    });
    await this.record(tx, actor, payout.id, 'settlement.payout_sent');
    return { materialChange: false };
  }

  /**
   * PROCESSING or UNKNOWN → SUCCEEDED by someone other than the executor, with evidence. Posts
   * N12/N13 with one debit line per allocation, each claimed by its own statement.
   */
  async confirm(tx: TransactionClient, input: OutcomeInput, actor: Actor): Promise<void> {
    const evidenceReference = textOf(input.evidenceReference, 'evidenceReference');
    const payout = await this.locked(tx, input.payoutId);
    this.assertDecidable(payout, input, actor);
    await this.settle(tx, payout, { confirmedBy: actor.userId, evidenceReference, actor });
  }

  /**
   * PROCESSING or UNKNOWN → SUCCEEDED: posts N12/N13 (one debit line per allocation, each claimed by
   * its own statement), moves the counters, and posts a confirmed fee (N14) with it. The caller
   * holds the §7.1 locks and has decided who may do this; money is posted only here.
   */
  async settle(tx: TransactionClient, payout: LockedPayout, by: SettleInput): Promise<void> {
    const allocations = payout.allocations;
    const posted = await this.posting.record(tx, {
      rule: POSTING_RULE[payout.method as PayoutMethod],
      sourceId: payout.id,
      marketId: payout.marketId,
      currency: payout.currency,
      input: {
        party: payout.partyType,
        partyId: payout.partyId,
        allocationsMinor: allocations.map((a) => a.amountMinor),
      },
      description: 'Settlement payout',
    });
    const entryIds = posted?.entryIds;
    if (!posted || !entryIds) {
      throw new DomainError(
        'CONFLICT',
        'LEDGER_POSTING_CONFLICT',
        'This payout was already posted.',
      );
    }
    // The debit lines come first, in allocation order; amounts alone would not tell them apart.
    await tx.settlementEntryClaim.createMany({
      data: allocations.map((a, i) => ({
        ledgerEntryId: entryIds[i]!,
        statementId: a.statementId,
        claimType: 'OWN_POSTING',
      })),
    });
    const fee = by.fee ? await this.postFee(tx, payout, by.fee) : undefined;
    await this.move(tx, payout.id, {
      status: 'SUCCEEDED',
      confirmedBy: by.confirmedBy ?? undefined,
      outcomeAt: new Date(),
      evidenceReference: by.evidenceReference,
      providerRef: by.providerRef,
      ledgerTransactionId: posted.transactionId,
      ...fee,
    });
    await this.finish(tx, payout);
    await this.closeCases(tx, payout.id, 'SUCCEEDED');
    await this.event(tx, PAYOUT_EVENTS.SUCCEEDED, payout.id);
    await this.record(tx, by.actor, payout.id, 'settlement.payout_confirmed', {
      ledgerTransactionId: posted.transactionId,
    });
  }

  /**
   * N14 for a confirmed fee: Dr expense_processing_fees / Cr bank_clearing, once per payout (the
   * ledger key is `(payout.fee, settlement_payout, payoutId)`). The platform bears it (D-041).
   * Refused for cash, which has no fee. Returns the columns to write.
   */
  private async postFee(
    tx: TransactionClient,
    payout: Pick<LockedPayout, 'id' | 'marketId' | 'currency' | 'method' | 'amountMinor'>,
    fee: NonNullable<SettleInput['fee']>,
  ): Promise<Record<string, bigint | string | undefined>> {
    if (payout.method === 'CASH') {
      throw invalid('PAYOUT_FEE_NOT_ALLOWED', 'A cash payout has no fee.');
    }
    if (fee.amountMinor <= 0n || fee.amountMinor > 1_000_000_000_000_000n) {
      throw invalid('PAYOUT_FEE_INVALID', 'The fee must be a positive amount of minor units.');
    }
    if (fee.amountMinor > payout.amountMinor) {
      throw invalid('PAYOUT_FEE_INVALID', 'The fee cannot be more than the payout.');
    }
    const feeReference = textOf(fee.reference, 'feeReference');
    const posted = await this.posting.record(tx, {
      rule: FEE_RULE,
      sourceId: payout.id,
      marketId: payout.marketId,
      currency: payout.currency,
      input: { amountMinor: fee.amountMinor },
      description: 'Payout fee',
    });
    if (!posted) throw invalid('PAYOUT_FEE_INVALID', 'The fee produced no posting.');
    return {
      feeMinor: fee.amountMinor,
      feeReference,
      feeConfirmedBy: fee.confirmedBy,
      feeLedgerTransactionId: posted.transactionId,
    };
  }

  /**
   * A confirmed fee, recorded after the payout succeeded (from the bank statement or the
   * provider's report) and posted as N14. Once per payout; never for cash.
   */
  async recordFee(
    tx: TransactionClient,
    input: PayoutStep & { feeMinor: bigint; reference: string },
    actor: Actor,
  ): Promise<void> {
    assertPayoutsEnabled(this.env);
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'SUCCEEDED' && payout.status !== 'RETURNED') {
      throw wrongState('A fee is recorded for a payout that succeeded.');
    }
    this.assertVersion(payout, input);
    // The person who records the fee did not send the payout (four eyes, as for outcomes).
    if (payout.executedBy === actor.userId) {
      throw fourEyesRequired('A person other than the sender records the fee.');
    }
    if (payout.feeLedgerTransactionId) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_FEE_ALREADY_RECORDED',
        'The fee was recorded already.',
      );
    }
    const fee = await this.postFee(tx, payout, {
      amountMinor: input.feeMinor,
      reference: input.reference,
      confirmedBy: actor.userId,
    });
    await this.move(tx, payout.id, fee);
    await this.record(tx, actor, payout.id, 'settlement.payout_fee_confirmed', {
      feeMinor: input.feeMinor.toString(),
    });
  }

  /** Closes the cases a decided payout no longer needs. Mismatch and contradiction stay for a person. */
  async closeCases(tx: TransactionClient, payoutId: string, resolution: string): Promise<void> {
    await tx.settlementPayoutCase.updateMany({
      where: {
        payoutId,
        status: 'OPEN',
        kind: { in: ['UNKNOWN_OUTCOME', 'PROCESSING_STALE', 'NOT_FOUND_PROPOSED'] },
      },
      data: {
        status: 'RESOLVED',
        resolution,
        resolvedAt: new Date(),
        leaseToken: null,
        leaseUntil: null,
      },
    });
  }

  /**
   * PROCESSING or UNKNOWN → FAILED by someone other than the executor, with evidence; the
   * reservation is released. An unknown outcome also needs the minimum age (§5.3).
   */
  async reportFailed(
    tx: TransactionClient,
    input: OutcomeInput & { failureCode?: string },
    actor: Actor,
    now = new Date(),
  ): Promise<void> {
    const evidenceReference = textOf(input.evidenceReference, 'evidenceReference');
    const payout = await this.locked(tx, input.payoutId);
    this.assertDecidable(payout, input, actor);
    if (payout.status === 'UNKNOWN') {
      const { notFoundMinAgeSeconds } = await this.policies.require(
        'settlement.reconciliation',
        { marketId: payout.marketId },
        tx,
      );
      if (now.getTime() - payout.unknownSince!.getTime() < notFoundMinAgeSeconds * 1000) {
        throw invalid(
          'PAYOUT_OUTCOME_UNKNOWN',
          'This outcome is unclear and too recent to be recorded as failed.',
        );
      }
    }
    await this.move(tx, payout.id, {
      status: 'FAILED',
      confirmedBy: actor.userId,
      outcomeAt: new Date(),
      evidenceReference,
      failureCode: input.failureCode ?? 'REPORTED_FAILED',
    });
    await this.finish(tx, payout);
    await this.closeCases(tx, payout.id, 'FAILED');
    await this.event(tx, PAYOUT_EVENTS.FAILED, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_failed');
  }

  /**
   * PROCESSING or UNKNOWN → FAILED from the provider's definitive answer, or after an approved
   * "not found" proposal. The reservation is released. Evidence comes from the provider or the
   * case, not from a person's say-so, so no confirming person is recorded.
   */
  async failFromProvider(
    tx: TransactionClient,
    payout: LockedPayout,
    failureCode: string,
    actor: Actor | null,
    providerRef?: string,
  ): Promise<void> {
    await this.move(tx, payout.id, {
      status: 'FAILED',
      outcomeAt: new Date(),
      failureCode,
      providerRef,
    });
    await this.finish(tx, payout);
    await this.closeCases(tx, payout.id, 'FAILED');
    await this.event(tx, PAYOUT_EVENTS.FAILED, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_failed', { failureCode });
  }

  /** PROCESSING → UNKNOWN from an ambiguous provider answer. Nothing is released. */
  async markUnknown(
    tx: TransactionClient,
    payout: LockedPayout,
    actor: Actor | null,
    providerRef?: string,
  ): Promise<void> {
    await this.move(tx, payout.id, {
      status: 'UNKNOWN',
      unknownSince: payout.unknownSince ?? new Date(),
      providerRef,
    });
    await this.finish(tx, payout);
    await this.event(tx, PAYOUT_EVENTS.UNKNOWN, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_unknown');
  }

  /** PROCESSING → UNKNOWN. Nothing is released: it is never assumed failed. */
  async reportUnknown(tx: TransactionClient, input: PayoutStep, actor: Actor): Promise<void> {
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'PROCESSING') {
      throw wrongState('Only a sent payout can have an unknown outcome.');
    }
    if (payout.method === 'PROVIDER') {
      throw invalid('PAYOUT_PROVIDER_OUTCOME', 'The provider decides a provider payout.');
    }
    this.assertVersion(payout, input);
    await this.markUnknown(tx, payout, actor);
  }

  /** Prepared proposals past their expiry time, oldest first. */
  async expiredProposals(limit: number, marketId?: string): Promise<string[]> {
    const rows = await this.prisma.settlementPayout.findMany({
      where: { status: 'PREPARED', expiresAt: { lt: new Date() }, marketId },
      orderBy: { expiresAt: 'asc' },
      take: limit,
      select: { id: true },
    });
    return rows.map((r) => r.id);
  }

  /** PREPARED → EXPIRED in its own transaction, with the same locks as any other transition. */
  expire(payoutId: string): Promise<boolean> {
    return this.prisma.$transaction(
      async (tx) => {
        const payout = await this.locked(tx, payoutId);
        if (payout.status !== 'PREPARED' || payout.expiresAt >= new Date()) return false;
        await this.move(tx, payout.id, { status: 'EXPIRED', outcomeAt: new Date() });
        await this.finish(tx, payout);
        await this.audit.record(
          {
            actorType: 'SYSTEM',
            action: 'settlement.payout_expired',
            resourceType: 'settlement_payout',
            resourceId: payout.id,
          },
          tx,
        );
        return true;
      },
      { maxWait: 10_000, timeout: 60_000 },
    );
  }

  /** When the payout still has to wait, until when (D-074l). Never asked of one already sent. */
  waitingUntil(
    tx: TransactionClient,
    payout: Pick<LockedPayout, 'stream' | 'marketId' | 'allocations'>,
  ): Promise<Date | null> {
    return this.waiting.waitingUntil(
      tx,
      payout.stream as Stream,
      payout.marketId,
      payout.allocations.map((a) => a.statementId),
    );
  }

  async assertWaited(
    tx: TransactionClient,
    payout: Pick<LockedPayout, 'stream' | 'marketId' | 'allocations'>,
  ): Promise<void> {
    const until = await this.waitingUntil(tx, payout);
    if (until) throw waitingRefusal(until);
  }

  /** Locked statements and the checked allocations, explicit or oldest first. */
  private async allocate(
    tx: TransactionClient,
    input: PreparePayoutInput,
    stream: Stream,
    currency: string,
  ): Promise<Allocation[]> {
    if (!input.allocations === (input.amountMinor === undefined)) {
      throw new DomainError(
        'INVALID_INPUT',
        'PAYOUT_ALLOCATION_INVALID',
        'Give either allocations or an amount.',
      );
    }
    let ids = input.allocations?.map((a) => a.statementId);
    if (ids) {
      if (ids.length < 1 || ids.length > MAX_ALLOCATIONS || new Set(ids).size !== ids.length) {
        throw new DomainError(
          'INVALID_INPUT',
          'PAYOUT_ALLOCATION_INVALID',
          `1 to ${MAX_ALLOCATIONS} different statements.`,
        );
      }
    } else {
      // The party lock keeps this list stable until the rows are locked.
      const open = await tx.$queryRaw<{ id: string }[]>`
        SELECT s.id::text AS id FROM settlement_statements s
        WHERE s.party_id = ${input.partyId}::uuid AND s.stream = ${stream}
          AND s.market_id = ${input.marketId}::uuid
          AND s.status = ANY(${[...PAYABLE_STATEMENT_STATUSES]}::text[])
          AND s.payable_minor - s.reserved_minor - s.paid_minor > 0
          AND NOT EXISTS (SELECT 1 FROM settlement_carries c WHERE c.from_statement_id = s.id)
        ORDER BY s.period_end, s.id LIMIT ${MAX_ALLOCATIONS}`;
      ids = open.map((r) => r.id);
    }
    await lockStatements(tx, ids);
    const rows = await tx.settlementStatement.findMany({
      where: { id: { in: ids } },
      select: {
        id: true,
        partyType: true,
        partyId: true,
        marketId: true,
        currency: true,
        status: true,
        periodEnd: true,
        payableMinor: true,
        reservedMinor: true,
        paidMinor: true,
        carryOut: { select: { toStatementId: true } },
      },
    });
    const byId = new Map(rows.map((r) => [r.id, r]));
    const headroom = (r: (typeof rows)[number]) => r.payableMinor - r.reservedMinor - r.paidMinor;
    const byStatement = (a: Allocation, b: Allocation) =>
      a.statementId.localeCompare(b.statementId);
    const overAllocated = () =>
      invalid('PAYOUT_OVER_ALLOCATED', 'The amount exceeds what is still payable.');
    // D-074l: a statement is paid only after its waiting time, by one clock.
    const payableFrom = await this.waiting.rule(stream, input.marketId, tx);
    const now = await this.waiting.now(tx);
    const waitsUntil = (r: (typeof rows)[number]) => {
      const from = payableFrom(r.periodEnd);
      return from && from > now ? from : null;
    };

    if (!input.allocations) {
      let left = input.amountMinor!;
      if (left <= 0n) throw overAllocated();
      const picked: Allocation[] = [];
      // Oldest first: the statements still waiting are at the end.
      let until: Date | null = null;
      for (const id of ids) {
        if (left === 0n) break;
        const row = byId.get(id)!;
        const from = waitsUntil(row);
        if (from) {
          // Kept only to say when enough would be payable.
          until = from;
          left -= headroom(row) < left ? headroom(row) : left;
          continue;
        }
        const available = headroom(row);
        const amountMinor = available < left ? available : left;
        if (amountMinor > 0n) picked.push({ statementId: id, amountMinor });
        left -= amountMinor > 0n ? amountMinor : 0n;
      }
      if (left !== 0n) throw overAllocated();
      if (until) throw waitingRefusal(until);
      return picked.sort(byStatement);
    }

    for (const a of input.allocations) {
      const row = byId.get(a.statementId);
      if (!row) throw statementNotFound();
      if (
        row.partyType !== input.partyType ||
        row.partyId !== input.partyId ||
        row.marketId !== input.marketId ||
        row.currency !== currency
      ) {
        throw invalid(
          'PAYOUT_ALLOCATION_MISMATCH',
          'A statement belongs to another party, market or currency.',
        );
      }
      if (row.status === 'PAYOUT_UNKNOWN') {
        throw invalid(
          'PAYOUT_OUTCOME_UNKNOWN',
          'A payout of this statement has an unknown outcome; resolve it first.',
        );
      }
      if (!PAYABLE_STATEMENT_STATUSES.includes(row.status as StatementStatus)) {
        throw invalid('PAYOUT_STATEMENT_NOT_PAYABLE', `This statement is ${row.status}.`);
      }
      if (row.carryOut) {
        throw invalid(
          'PAYOUT_STATEMENT_NOT_PAYABLE',
          'This statement is being carried into a later one.',
        );
      }
      if (a.amountMinor <= 0n || a.amountMinor > headroom(row)) throw overAllocated();
      const from = waitsUntil(row);
      if (from) throw waitingRefusal(from);
    }
    return [...input.allocations].sort(byStatement);
  }

  private async assertRetryable(
    tx: TransactionClient,
    previousId: string,
    input: PreparePayoutInput,
  ): Promise<void> {
    const previous = await tx.settlementPayout.findUnique({
      where: { id: previousId },
      select: {
        status: true,
        partyId: true,
        marketId: true,
        retriedBy: { select: { id: true } },
      },
    });
    if (
      !previous ||
      previous.partyId !== input.partyId ||
      previous.marketId !== input.marketId ||
      !['FAILED', 'CANCELLED'].includes(previous.status) ||
      previous.retriedBy
    ) {
      throw invalid(
        'PAYOUT_RETRY_NOT_ALLOWED',
        'Only a failed or cancelled payout of this party, not yet retried, can be replaced.',
      );
    }
  }

  /** The §7.1 lock order for an existing payout. Allocations never change, so are read first. */
  async locked(tx: TransactionClient, payoutId: string) {
    const scope = await tx.settlementPayout.findUnique({
      where: { id: payoutId },
      select: {
        stream: true,
        partyId: true,
        marketId: true,
        allocations: { select: { statementId: true } },
      },
    });
    if (!scope) throw notFound();
    await lockParty(tx, scope.stream, scope.partyId, scope.marketId);
    await lockStatements(
      tx,
      scope.allocations.map((a) => a.statementId),
    );
    await tx.$queryRaw`
      SELECT id::text FROM settlement_payouts WHERE id = ${payoutId}::uuid FOR UPDATE`;
    await tx.$queryRaw`
      SELECT d.id::text FROM payout_destinations d
      JOIN settlement_payouts p ON p.destination_id = d.id
      WHERE p.id = ${payoutId}::uuid FOR SHARE OF d`;
    return tx.settlementPayout.findUniqueOrThrow({
      where: { id: payoutId },
      include: { allocations: { orderBy: { statementId: 'asc' } } },
    });
  }

  private async destination(tx: TransactionClient, id: string) {
    await tx.$queryRaw`SELECT id::text FROM payout_destinations WHERE id = ${id}::uuid FOR SHARE`;
    return tx.payoutDestination.findUnique({
      where: { id },
      select: {
        id: true,
        partyType: true,
        partyId: true,
        marketId: true,
        currency: true,
        method: true,
        version: true,
        status: true,
      },
    });
  }

  /**
   * A destination awaiting verification after a bank return refuses the step and keeps the payout
   * and its reservation: it goes on once staff verified the account again, or is cancelled.
   */
  async assertDestinationNotReturned(
    tx: TransactionClient,
    payout: { destinationId: string },
  ): Promise<void> {
    const destination = await this.destination(tx, payout.destinationId);
    if (destination?.status === 'REVERIFICATION_REQUIRED') throw reverificationRequired();
  }

  /** §5.1: a replaced or retired destination (or any changed term) cancels the payout. */
  async cancelIfChanged(
    tx: TransactionClient,
    payout: LockedPayout,
    actor: Actor | null,
  ): Promise<boolean> {
    const destination = await this.destination(tx, payout.destinationId);
    const hash = approvalHash({
      payoutId: payout.id,
      partyType: payout.partyType,
      partyId: payout.partyId,
      marketId: payout.marketId,
      currency: payout.currency,
      method: payout.method,
      amountMinor: payout.amountMinor,
      allocations: payout.allocations,
      destinationId: payout.destinationId,
      destinationVersion: destination?.version ?? 0,
    });
    if (destination?.status === 'VERIFIED' && hash === payout.approvalHash) return false;
    await this.release(tx, payout, 'CANCELLED', actor, 'MATERIAL_CHANGE', 'MATERIAL_CHANGE');
    return true;
  }

  async release(
    tx: TransactionClient,
    payout: { id: string; allocations: Allocation[] },
    status: 'REJECTED' | 'CANCELLED',
    actor: Actor | null,
    reason: string,
    failureCode?: string,
  ): Promise<void> {
    await this.move(tx, payout.id, {
      status,
      closedBy: actor?.userId,
      closeReason: reason,
      failureCode,
      outcomeAt: new Date(),
    });
    await this.finish(tx, payout);
    await this.record(tx, actor, payout.id, `settlement.payout_${status.toLowerCase()}`, {
      reason,
    });
  }

  async move(
    tx: TransactionClient,
    payoutId: string,
    data: Record<string, string | bigint | Date | undefined>,
  ): Promise<void> {
    await tx.settlementPayout.updateMany({
      where: { id: payoutId },
      data: { ...data, version: { increment: 1 } },
    });
  }

  finish(tx: TransactionClient, payout: { allocations: { statementId: string }[] }): Promise<void> {
    return rederiveStatements(
      tx,
      payout.allocations.map((a) => a.statementId),
    );
  }

  assertVersion(payout: { version: number }, input: PayoutStep): void {
    if (payout.version !== input.expectedVersion) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_VERSION_CONFLICT',
        'The payout changed since it was read.',
      );
    }
  }

  private assertDecidable(
    payout: { status: string; version: number; executedBy: string | null; method: string },
    input: PayoutStep,
    actor: Actor,
  ): void {
    if (payout.status !== 'PROCESSING' && payout.status !== 'UNKNOWN') {
      throw wrongState('Only a sent payout can be decided.');
    }
    // A provider payout is decided by the provider's evidence or an approved "not found" case.
    if (payout.method === 'PROVIDER') {
      throw invalid('PAYOUT_PROVIDER_OUTCOME', 'The provider decides a provider payout.');
    }
    if (payout.executedBy === actor.userId) {
      throw fourEyesRequired('A person other than the sender must decide the outcome.');
    }
    this.assertVersion(payout, input);
  }

  event(tx: TransactionClient, eventType: string, payoutId: string) {
    return this.outbox.append(tx, {
      eventType,
      aggregateType: 'settlement_payout',
      aggregateId: payoutId,
      payload: { payoutId },
    });
  }

  /** An audit row for a person, or for the system when `actor` is null. */
  record(
    tx: TransactionClient,
    actor: Actor | null,
    payoutId: string,
    action: string,
    metadata?: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: actor ? 'USER' : 'SYSTEM',
        actorId: actor?.userId,
        action,
        resourceType: 'settlement_payout',
        resourceId: payoutId,
        requestId: actor?.requestId,
        metadata,
      },
      tx,
    );
  }
}
