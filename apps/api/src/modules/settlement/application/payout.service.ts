import { Inject, Injectable } from '@nestjs/common';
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
} as const;

const POSTING_RULE: Record<'BANK_TRANSFER' | 'CASH', string> = {
  BANK_TRANSFER: 'payout.settled.bank',
  CASH: 'payout.settled.cash',
};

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
    @Inject(APP_ENV) private readonly env: AppEnv,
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
    if (input.method === 'PROVIDER' || !policy.methods.includes(input.method)) {
      throw invalid('PAYOUT_METHOD_NOT_ENABLED', 'This payout method is not enabled.');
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
    this.assertVersion(payout, input);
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
    const allocations = payout.allocations;
    const posted = await this.posting.record(tx, {
      rule: POSTING_RULE[payout.method as 'BANK_TRANSFER' | 'CASH'],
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
    await this.move(tx, payout.id, {
      status: 'SUCCEEDED',
      confirmedBy: actor.userId,
      outcomeAt: new Date(),
      evidenceReference,
      ledgerTransactionId: posted.transactionId,
    });
    await this.finish(tx, payout);
    await this.event(tx, PAYOUT_EVENTS.SUCCEEDED, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_confirmed', {
      ledgerTransactionId: posted.transactionId,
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
    await this.event(tx, PAYOUT_EVENTS.FAILED, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_failed');
  }

  /** PROCESSING → UNKNOWN. Nothing is released: it is never assumed failed. */
  async reportUnknown(tx: TransactionClient, input: PayoutStep, actor: Actor): Promise<void> {
    const payout = await this.locked(tx, input.payoutId);
    if (payout.status !== 'PROCESSING') {
      throw wrongState('Only a sent payout can have an unknown outcome.');
    }
    this.assertVersion(payout, input);
    await this.move(tx, payout.id, { status: 'UNKNOWN', unknownSince: new Date() });
    await this.finish(tx, payout);
    await this.event(tx, PAYOUT_EVENTS.UNKNOWN, payout.id);
    await this.record(tx, actor, payout.id, 'settlement.payout_unknown');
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

    if (!input.allocations) {
      let left = input.amountMinor!;
      if (left <= 0n) throw overAllocated();
      const picked: Allocation[] = [];
      for (const id of ids) {
        if (left === 0n) break;
        const available = headroom(byId.get(id)!);
        const amountMinor = available < left ? available : left;
        if (amountMinor > 0n) picked.push({ statementId: id, amountMinor });
        left -= amountMinor > 0n ? amountMinor : 0n;
      }
      if (left !== 0n) throw overAllocated();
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
  private async locked(tx: TransactionClient, payoutId: string) {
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

  /** §5.1: a replaced or retired destination (or any changed term) cancels the payout. */
  private async cancelIfChanged(
    tx: TransactionClient,
    payout: Awaited<ReturnType<PayoutService['locked']>>,
    actor: Actor,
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

  private async release(
    tx: TransactionClient,
    payout: { id: string; allocations: Allocation[] },
    status: 'REJECTED' | 'CANCELLED',
    actor: Actor,
    reason: string,
    failureCode?: string,
  ): Promise<void> {
    await this.move(tx, payout.id, {
      status,
      closedBy: actor.userId,
      closeReason: reason,
      failureCode,
      outcomeAt: new Date(),
    });
    await this.finish(tx, payout);
    await this.record(tx, actor, payout.id, `settlement.payout_${status.toLowerCase()}`, {
      reason,
    });
  }

  private async move(
    tx: TransactionClient,
    payoutId: string,
    data: Record<string, string | Date | undefined>,
  ): Promise<void> {
    await tx.settlementPayout.updateMany({
      where: { id: payoutId },
      data: { ...data, version: { increment: 1 } },
    });
  }

  private finish(
    tx: TransactionClient,
    payout: { allocations: { statementId: string }[] },
  ): Promise<void> {
    return rederiveStatements(
      tx,
      payout.allocations.map((a) => a.statementId),
    );
  }

  private assertVersion(payout: { version: number }, input: PayoutStep): void {
    if (payout.version !== input.expectedVersion) {
      throw new DomainError(
        'CONFLICT',
        'PAYOUT_VERSION_CONFLICT',
        'The payout changed since it was read.',
      );
    }
  }

  private assertDecidable(
    payout: { status: string; version: number; executedBy: string | null },
    input: PayoutStep,
    actor: Actor,
  ): void {
    if (payout.status !== 'PROCESSING' && payout.status !== 'UNKNOWN') {
      throw wrongState('Only a sent payout can be decided.');
    }
    if (payout.executedBy === actor.userId) {
      throw fourEyesRequired('A person other than the sender must decide the outcome.');
    }
    this.assertVersion(payout, input);
  }

  private event(tx: TransactionClient, eventType: string, payoutId: string) {
    return this.outbox.append(tx, {
      eventType,
      aggregateType: 'settlement_payout',
      aggregateId: payoutId,
      payload: { payoutId },
    });
  }

  private record(
    tx: TransactionClient,
    actor: Actor,
    payoutId: string,
    action: string,
    metadata?: Record<string, string>,
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'settlement_payout',
        resourceId: payoutId,
        requestId: actor.requestId,
        metadata,
      },
      tx,
    );
  }
}
