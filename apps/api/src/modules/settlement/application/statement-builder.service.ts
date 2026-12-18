import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { LedgerSettlementReader, type SettlementScope } from '../../ledger/ledger.public.js';
import { contentHash } from '../domain/hash.js';
import {
  assertUnchanged,
  lockParty,
  lockStatements,
  reasonOf,
  statementNotFound,
} from './statement-lock.js';
import {
  effectOf,
  OPEN_DRAFT_STATUSES,
  type Stream,
  STREAM_SPECS,
  STREAMS,
  totalsOf,
} from '../domain/statement.js';

export const STATEMENT_READY_EVENT = 'settlement.statement_ready';
export const RUN_REQUESTED_EVENT = 'settlement.run_requested';

export interface ManualRunInput {
  marketId: string;
  stream: Stream;
  /** Entries up to this instant (inclusive) are claimed; never in the future. */
  cutoffAt: Date;
  actorId: string;
  requestId?: string;
}

export interface VoidInput {
  statementId: string;
  actorId: string;
  reason: string;
  /** The version and content hash the caller saw. */
  expectedVersion: number;
  expectedHash: string;
  requestId?: string;
}

export interface RunResult {
  runId: string;
  status: string;
  statementCount: number;
  /** Parties left alone because they already have an open draft. */
  skippedPartyIds: string[];
}

type PartyOutcome = 'BUILT' | 'SKIPPED' | 'NOTHING';

const LEASE_MS = 5 * 60_000;
const PARTY_ATTEMPTS = 3;
const TX = { maxWait: 10_000, timeout: 60_000 };

/** A lost race on a claim, the open-draft index or the period constraint: try the party again. */
function isConflict(error: unknown): boolean {
  const e = error as { code?: string; message?: string };
  return e.code === 'P2002' || /23505|23P01/.test(e.message ?? '');
}

/** Where a remainder is held after normalisation, so approving the carrier can offset it. */
const carryAccount = (stream: Stream, remainderMinor: bigint) => {
  if (stream === 'COURIER_EARNINGS') return 'courier_payable';
  return remainderMinor > 0n ? 'merchant_payable' : 'merchant_receivable';
};

/**
 * Builds statements from the ledger (settlement-lifecycle §4.2), one transaction per party, and
 * voids drafts. A statement claims the unclaimed entries up to the cutoff and brings forward the
 * remainders of earlier approved statements.
 */
@Injectable()
export class StatementBuilderService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerSettlementReader,
    private readonly outbox: OutboxWriter,
    private readonly audit: AuditLogService,
  ) {}

  /** Creates a manual run and builds it here. The API queues it instead (createRun). */
  async requestManualRun(input: ManualRunInput): Promise<RunResult> {
    return this.buildRun(await this.createRun(input));
  }

  /** Records a manual run and asks the worker to build it (`settlement.run_requested`). */
  async createRun(input: ManualRunInput): Promise<string> {
    if (!STREAMS.includes(input.stream)) {
      throw new DomainError('INVALID_INPUT', 'SETTLEMENT_STREAM_INVALID', 'Unknown stream.');
    }
    if (input.cutoffAt.getTime() > Date.now()) {
      throw new DomainError(
        'INVALID_INPUT',
        'SETTLEMENT_CUTOFF_IN_FUTURE',
        'The cutoff cannot be in the future.',
        [{ field: 'cutoffAt', issue: 'must not be later than now' }],
      );
    }
    const run = await this.prisma.$transaction(async (tx) => {
      const market = await tx.market.findUnique({
        where: { id: input.marketId },
        select: { id: true },
      });
      if (!market) {
        throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
      }
      const [created] = await tx.settlementRun.createManyAndReturn({
        data: [
          {
            marketId: input.marketId,
            stream: input.stream,
            cutoffAt: input.cutoffAt,
            trigger: 'MANUAL',
            requestedBy: input.actorId,
          },
        ],
        skipDuplicates: true,
        select: { id: true },
      });
      if (!created) {
        throw new DomainError(
          'CONFLICT',
          'SETTLEMENT_RUN_EXISTS',
          'A run for this market, stream and cutoff already exists.',
        );
      }
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: input.actorId,
          action: 'settlement.run_requested',
          resourceType: 'settlement_run',
          resourceId: created.id,
          requestId: input.requestId,
          metadata: {
            marketId: input.marketId,
            stream: input.stream,
            cutoffAt: input.cutoffAt.toISOString(),
          },
        },
        tx,
      );
      await this.outbox.append(tx, {
        eventType: RUN_REQUESTED_EVENT,
        aggregateType: 'settlement_run',
        aggregateId: created.id,
        payload: { runId: created.id },
      });
      return created;
    });
    return run.id;
  }

  /**
   * Claims the run with a lease and builds every party with unclaimed entries. Safe to call again:
   * a finished run is returned as it is, and committed parties are skipped or have nothing left.
   */
  async buildRun(runId: string): Promise<RunResult> {
    const claimed = await this.prisma.settlementRun.updateMany({
      where: {
        id: runId,
        OR: [
          { status: { in: ['PENDING', 'FAILED'] } },
          { status: 'BUILDING', leaseUntil: { lt: new Date() } },
        ],
      },
      data: { status: 'BUILDING', leaseUntil: new Date(Date.now() + LEASE_MS) },
    });
    const run = await this.prisma.settlementRun.findUnique({
      where: { id: runId },
      include: { market: { select: { currencyCode: true } } },
    });
    if (!run) throw new DomainError('NOT_FOUND', 'SETTLEMENT_RUN_NOT_FOUND', 'Run not found.');
    if (claimed.count === 0) {
      return {
        runId,
        status: run.status,
        statementCount: run.statementCount,
        skippedPartyIds: run.skipped as string[],
      };
    }

    const stream = run.stream as Stream;
    const spec = STREAM_SPECS[stream];
    const scope: SettlementScope = {
      marketId: run.marketId,
      currency: run.market.currencyCode,
      ownerType: spec.partyType,
      codes: spec.codes,
    };
    const skipped: string[] = [];
    try {
      const parties = await this.partiesToBuild(run.cutoffAt, stream, scope);
      for (const partyId of parties) {
        const outcome = await this.buildPartyWithRetry(run, stream, scope, partyId);
        if (outcome === 'SKIPPED') skipped.push(partyId);
        await this.prisma.settlementRun.updateMany({
          where: { id: runId, status: 'BUILDING' },
          data: { leaseUntil: new Date(Date.now() + LEASE_MS) },
        });
      }
    } catch (error) {
      await this.prisma.settlementRun.updateMany({
        where: { id: runId, status: 'BUILDING' },
        data: { status: 'FAILED', leaseUntil: null },
      });
      throw error;
    }
    const statementCount = await this.prisma.settlementStatement.count({ where: { runId } });
    await this.prisma.settlementRun.updateMany({
      where: { id: runId, status: 'BUILDING' },
      data: { status: 'DONE', leaseUntil: null, statementCount, skipped },
    });
    return { runId, status: 'DONE', statementCount, skippedPartyIds: skipped };
  }

  /** Voids a DRAFT and releases everything it claimed; the snapshot stays for audit. */
  async voidStatement(input: VoidInput): Promise<void> {
    const reason = reasonOf(input.reason);
    const party = await this.prisma.settlementStatement.findUnique({
      where: { id: input.statementId },
      select: { stream: true, partyId: true, marketId: true },
    });
    if (!party) throw statementNotFound();
    await this.prisma.$transaction(async (tx) => {
      await lockParty(tx, party.stream, party.partyId, party.marketId);
      await lockStatements(tx, [input.statementId]);
      const current = await tx.settlementStatement.findUniqueOrThrow({
        where: { id: input.statementId },
        select: { status: true, version: true, contentHash: true },
      });
      if (current.status !== 'DRAFT') {
        throw new DomainError(
          'CONFLICT',
          'SETTLEMENT_NOT_DRAFT',
          'Only a draft statement can be voided.',
        );
      }
      assertUnchanged(current, input);
      // updateMany returns no row: the client cannot read period_start back when it is -infinity.
      await tx.settlementStatement.updateMany({
        where: { id: input.statementId },
        data: {
          status: 'VOIDED',
          voidedBy: input.actorId,
          voidReason: reason,
          version: { increment: 1 },
        },
      });
      await tx.settlementEntryClaim.deleteMany({ where: { statementId: input.statementId } });
      await tx.settlementCarry.deleteMany({ where: { toStatementId: input.statementId } });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: input.actorId,
          action: 'settlement.statement_voided',
          resourceType: 'settlement_statement',
          resourceId: input.statementId,
          requestId: input.requestId,
          metadata: { reason },
        },
        tx,
      );
    }, TX);
  }

  /** Parties with unclaimed entries up to the cutoff, or a remainder to bring forward. */
  private async partiesToBuild(
    cutoff: Date,
    stream: Stream,
    scope: SettlementScope,
  ): Promise<string[]> {
    const unclaimed = await this.ledger.ownersWithUnclaimed(this.prisma, scope, cutoff);
    const carryable = await this.carryable(this.prisma, stream, scope, cutoff);
    return [...new Set([...unclaimed, ...carryable.map((c) => c.partyId)])].sort();
  }

  /**
   * Approved statements with a remainder that no later statement holds: nothing reserved by a
   * payout and no carry row (a draft carrier holds its source until it is voided). The database
   * trigger on carries checks the same rules.
   */
  private carryable(
    db: TransactionClient,
    stream: Stream,
    scope: SettlementScope,
    cutoff: Date,
    partyId: string | null = null,
  ) {
    return db.$queryRaw<{ id: string; partyId: string; remainderMinor: bigint }[]>`
      SELECT id, "partyId", "remainderMinor" FROM (
        SELECT s.id::text AS id, s.party_id::text AS "partyId",
          (CASE WHEN s.net_minor >= 0 THEN s.payable_minor - s.paid_minor
                ELSE -(s.receivable_minor - s.collected_minor) END)::bigint AS "remainderMinor"
        FROM settlement_statements s
        WHERE s.stream = ${stream} AND s.market_id = ${scope.marketId}::uuid
          AND s.currency = ${scope.currency} AND s.period_end < ${cutoff}
          AND s.status IN ('APPROVED', 'PARTIALLY_PAID', 'PAYOUT_FAILED') AND s.reserved_minor = 0
          AND (${partyId}::uuid IS NULL OR s.party_id = ${partyId}::uuid)
          AND NOT EXISTS (SELECT 1 FROM settlement_carries c WHERE c.from_statement_id = s.id)
          AND NOT EXISTS (SELECT 1 FROM settlement_collections col
                          WHERE col.statement_id = s.id AND col.status = 'RECORDED')
      ) r WHERE "remainderMinor" <> 0 ORDER BY id`;
  }

  private async buildPartyWithRetry(
    run: { id: string; cutoffAt: Date },
    stream: Stream,
    scope: SettlementScope,
    partyId: string,
  ): Promise<PartyOutcome> {
    for (let attempt = 1; ; attempt++) {
      try {
        return await this.buildParty(run, stream, scope, partyId);
      } catch (error) {
        if (attempt >= PARTY_ATTEMPTS || !isConflict(error)) throw error;
      }
    }
  }

  private buildParty(
    run: { id: string; cutoffAt: Date },
    stream: Stream,
    scope: SettlementScope,
    partyId: string,
  ): Promise<PartyOutcome> {
    return this.prisma.$transaction(async (tx) => {
      await lockParty(tx, stream, partyId, scope.marketId);
      const open = await tx.settlementStatement.count({
        where: {
          stream,
          partyId,
          marketId: scope.marketId,
          status: { in: [...OPEN_DRAFT_STATUSES] },
        },
      });
      if (open > 0) return 'SKIPPED';
      // NULL when this is the party's first live statement: the period starts at -infinity.
      const [latest] = await tx.$queryRaw<{ start: Date | null }[]>`
        SELECT max(period_end) AS start FROM settlement_statements
        WHERE stream = ${stream} AND party_id = ${partyId}::uuid
          AND market_id = ${scope.marketId}::uuid AND status <> 'VOIDED'`;
      const start = latest?.start ?? null;
      if (start && start >= run.cutoffAt) return 'NOTHING';

      const found = await this.carryable(tx, stream, scope, run.cutoffAt, partyId);
      if (found.length > 0) {
        await lockStatements(
          tx,
          found.map((c) => c.id),
        );
      }
      const entries = await this.ledger.unclaimedEntries(tx, scope, partyId, run.cutoffAt);
      if (entries.length === 0 && found.length === 0) return 'NOTHING';

      // Brought-forward remainders first, then the period's entries.
      const carried = found.map((c, index) => ({
        lineNo: index + 1,
        lineType: 'BROUGHT_FORWARD' as const,
        ledgerEntryId: null,
        accountCode: carryAccount(stream, c.remainderMinor),
        side: c.remainderMinor > 0n ? ('CREDIT' as const) : ('DEBIT' as const),
        amountMinor: c.remainderMinor > 0n ? c.remainderMinor : -c.remainderMinor,
        effectMinor: c.remainderMinor,
        carriedFromStatementId: c.id,
      }));
      const periodLines = entries.map((e, index) => ({
        lineNo: carried.length + index + 1,
        lineType: 'ENTRY' as const,
        ledgerEntryId: e.entryId,
        ledgerTransactionId: e.transactionId,
        occurredAt: e.occurredAt,
        kind: e.kind,
        sourceType: e.sourceType,
        sourceId: e.sourceId,
        orderId: e.orderId,
        accountCode: e.accountCode,
        side: e.side,
        amountMinor: e.amountMinor,
        effectMinor: effectOf(e.side, e.amountMinor),
        carriedFromStatementId: null,
      }));
      const lines = [...carried, ...periodLines];

      const statement = await tx.settlementStatement.create({
        data: {
          runId: run.id,
          stream,
          partyType: scope.ownerType,
          partyId,
          marketId: scope.marketId,
          currency: scope.currency,
          ...(start ? { periodStart: start } : {}),
          periodEnd: run.cutoffAt,
          ...totalsOf(lines),
          contentHash: contentHash(lines),
          lineCount: lines.length,
        },
        select: { id: true },
      });
      // Carries and claims before lines: the line guard checks each line against them.
      await tx.settlementCarry.createMany({
        data: carried.map((l) => ({
          fromStatementId: l.carriedFromStatementId,
          toStatementId: statement.id,
          amountMinor: l.effectMinor,
        })),
      });
      await tx.settlementEntryClaim.createMany({
        data: periodLines.map((l) => ({
          ledgerEntryId: l.ledgerEntryId,
          statementId: statement.id,
          claimType: 'PERIOD',
        })),
      });
      await tx.settlementStatementLine.createMany({
        data: lines.map((l) => ({ ...l, statementId: statement.id })),
      });
      await this.outbox.append(tx, {
        eventType: STATEMENT_READY_EVENT,
        aggregateType: 'settlement_statement',
        aggregateId: statement.id,
        payload: { statementId: statement.id },
      });
      return 'BUILT';
    }, TX);
  }
}
