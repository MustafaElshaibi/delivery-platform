import { Injectable } from '@nestjs/common';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  csvRow,
  LedgerSettlementReader,
  moneyCells,
  PartyNames,
  type PostingSummary,
  resolveReportScope,
  type ResolvedScope,
  validateReportRange,
} from '../../ledger/ledger.public.js';
import {
  isPostingOf,
  matchPostings,
  orphanEvent,
  PayoutReportTotals,
  REPORT_KINDS,
  type ReportEvent,
  type ReportRecord,
} from '../domain/payout-report.js';
import { HOLDS_OUTSTANDING } from './open-statements.js';

const BATCH = 500;
const IN_FLIGHT = ['PREPARED', 'APPROVED', 'PROCESSING', 'UNKNOWN'] as const;
const SNAPSHOT = { isolationLevel: 'RepeatableRead', timeout: 60_000 } as const;

const EVENT_NAMES = {
  SETTLED: 'PAYOUT_SETTLED',
  FEE: 'PAYOUT_FEE',
  RETURNED: 'PAYOUT_RETURNED',
  COLLECTION: 'COLLECTION_CONFIRMED',
} as const;

export interface PayoutReportInput {
  marketId: string;
  from: Date;
  to: Date;
}

interface PayoutLinks {
  id: string;
  stream: string;
  partyType: string;
  partyId: string;
  method: string;
  amountMinor: bigint;
  feeMinor: bigint;
  ledgerTransactionId: string | null;
  feeLedgerTransactionId: string | null;
  returnLedgerTransactionId: string | null;
  outcomeAt: Date | null;
  returnedAt: Date | null;
  createdAt: Date;
}

const PAYOUT_LINKS = {
  id: true,
  stream: true,
  partyType: true,
  partyId: true,
  method: true,
  amountMinor: true,
  feeMinor: true,
  ledgerTransactionId: true,
  feeLedgerTransactionId: true,
  returnLedgerTransactionId: true,
  outcomeAt: true,
  returnedAt: true,
  createdAt: true,
} as const;

/** The postings a payout row points at: at most the payout, its fee and its return. */
function recordsOfPayout(p: PayoutLinks): ReportRecord[] {
  const base = {
    recordId: p.id,
    stream: p.stream,
    partyType: p.partyType,
    partyId: p.partyId,
    method: p.method,
  };
  const records: ReportRecord[] = [];
  if (p.ledgerTransactionId) {
    records.push({
      ...base,
      check: 'SETTLED',
      valueMinor: p.amountMinor,
      ledgerTransactionId: p.ledgerTransactionId,
      sourceId: p.id,
      recordedAt: p.outcomeAt ?? p.createdAt,
    });
  }
  if (p.feeLedgerTransactionId) {
    records.push({
      ...base,
      check: 'FEE',
      valueMinor: p.feeMinor,
      ledgerTransactionId: p.feeLedgerTransactionId,
      sourceId: p.id,
      recordedAt: p.outcomeAt ?? p.createdAt,
    });
  }
  if (p.returnLedgerTransactionId) {
    records.push({
      ...base,
      check: 'RETURNED',
      valueMinor: p.amountMinor,
      ledgerTransactionId: p.returnLedgerTransactionId,
      // A reversal's source is the transaction it reverses.
      sourceId: p.ledgerTransactionId ?? '',
      recordedAt: p.returnedAt ?? p.createdAt,
    });
  }
  return records;
}

interface CollectionLinks {
  id: string;
  channel: string;
  amountMinor: bigint;
  ledgerTransactionId: string | null;
  decidedAt: Date | null;
  createdAt: Date;
  statement: { stream: string; partyType: string; partyId: string };
}

const COLLECTION_LINKS = {
  id: true,
  channel: true,
  amountMinor: true,
  ledgerTransactionId: true,
  decidedAt: true,
  createdAt: true,
  statement: { select: { stream: true, partyType: true, partyId: true } },
} as const;

function recordsOfCollection(c: CollectionLinks): ReportRecord[] {
  return c.ledgerTransactionId
    ? [
        {
          check: 'COLLECTION',
          recordId: c.id,
          ...c.statement,
          method: c.channel,
          valueMinor: c.amountMinor,
          ledgerTransactionId: c.ledgerTransactionId,
          sourceId: c.id,
          recordedAt: c.decidedAt ?? c.createdAt,
        },
      ]
    : [];
}

/**
 * Payout, fee and collection reports for Finance (T-SETTLEMENT-005). Read-only. Settlement rows
 * are matched with ledger postings read through the ledger's port; the ledger posting's
 * occurrence time decides the period of both sides.
 */
@Injectable()
export class SettlementReportsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ledger: LedgerSettlementReader,
    private readonly partyNames: PartyNames,
  ) {}

  async payouts(input: PayoutReportInput) {
    validateReportRange(input.from, input.to);
    return this.prisma.$transaction(async (tx) => {
      const scope = await resolveReportScope(tx, { marketId: input.marketId });
      const totals = new PayoutReportTotals();
      for await (const page of this.events(tx, input)) {
        for (const event of page) totals.add(event);
      }
      return {
        ...scope,
        from: input.from.toISOString(),
        to: input.to.toISOString(),
        ...totals.result(),
      };
    }, SNAPSHOT);
  }

  /** Validated before the generator is returned, so a refusal is a normal error response. */
  async payoutsCsv(input: PayoutReportInput): Promise<AsyncGenerator<string>> {
    validateReportRange(input.from, input.to);
    const scope = await resolveReportScope(this.prisma, { marketId: input.marketId });
    return this.csvRows(scope, input);
  }

  private async *csvRows(scope: ResolvedScope, input: PayoutReportInput): AsyncGenerator<string> {
    const x = scope.exponent;
    yield csvRow([
      'event',
      'record_id',
      'stream',
      'party_type',
      'party_id',
      'party_name',
      'method',
      'occurred_at',
      'amount_minor',
      'amount',
      'fee_minor',
      'fee',
      'ledger_amount_minor',
      'ledger_amount',
      'currency',
      'ledger_transaction_id',
      'check_result',
    ]);
    const cells = (minor: bigint | null) => (minor === null ? ['', ''] : moneyCells(minor, x));
    for await (const page of this.events(this.prisma, input)) {
      const names = await this.partyNames.lookup(page.flatMap((e) => (e.record ? [e.record] : [])));
      for (const event of page) {
        const r = event.record;
        const fee = event.check === 'FEE';
        yield csvRow([
          (event.ledgerMinor ?? 0n) < 0n
            ? `${EVENT_NAMES[event.check]}_REVERSED`
            : EVENT_NAMES[event.check],
          r?.recordId ?? '',
          r?.stream ?? '',
          r?.partyType ?? '',
          r?.partyId ?? '',
          r ? (PartyNames.nameOf(names, r) ?? '') : '',
          r?.method ?? '',
          event.occurredAt.toISOString(),
          ...cells(r ? (fee ? 0n : r.valueMinor) : null),
          ...cells(r ? (fee ? r.valueMinor : 0n) : null),
          ...cells(event.ledgerMinor),
          scope.currency,
          event.ledgerTransactionId,
          event.result,
        ]);
      }
    }
  }

  /**
   * Every event of the period, in pages: first one per ledger posting (oldest first), then the
   * rows dated in the period whose posting the ledger does not have.
   */
  private async *events(
    db: TransactionClient,
    input: PayoutReportInput,
  ): AsyncGenerator<ReportEvent[]> {
    const matched = new Set<string>();
    const keyOf = (r: ReportRecord) => `${r.check}:${r.recordId}`;
    let after: PostingSummary | undefined;
    for (;;) {
      const postings = await this.ledger.postingsInPeriod(
        db,
        { ...input, kinds: REPORT_KINDS },
        after,
        BATCH,
      );
      const records = await this.recordsPointingAt(
        db,
        input.marketId,
        postings.map((p) => p.transactionId),
      );
      const events = matchPostings(input.marketId, postings, records);
      for (const e of events) if (e.record) matched.add(keyOf(e.record));
      if (events.length > 0) yield events;
      after = postings.at(-1);
      if (postings.length < BATCH) break;
    }
    for await (const records of this.recordsDatedIn(db, input)) {
      const unmatched = records.filter(
        (r) => !matched.has(keyOf(r)) && r.recordedAt >= input.from && r.recordedAt <= input.to,
      );
      const found = await this.ledger.postingsById(
        db,
        unmatched.map((r) => r.ledgerTransactionId),
      );
      const byId = new Map(found.map((p) => [p.transactionId, p]));
      const orphans = unmatched.filter(
        (r) => !isPostingOf(byId.get(r.ledgerTransactionId), r, input.marketId),
      );
      if (orphans.length > 0) yield orphans.map(orphanEvent);
    }
  }

  private async recordsPointingAt(
    db: TransactionClient,
    marketId: string,
    ids: string[],
  ): Promise<ReportRecord[]> {
    if (ids.length === 0) return [];
    const payouts = await db.settlementPayout.findMany({
      where: {
        marketId,
        OR: [
          { ledgerTransactionId: { in: ids } },
          { feeLedgerTransactionId: { in: ids } },
          { returnLedgerTransactionId: { in: ids } },
        ],
      },
      select: PAYOUT_LINKS,
    });
    const collections = await db.settlementCollection.findMany({
      where: { ledgerTransactionId: { in: ids }, statement: { marketId } },
      select: COLLECTION_LINKS,
    });
    return [...payouts.flatMap(recordsOfPayout), ...collections.flatMap(recordsOfCollection)];
  }

  /** Posted rows whose own time is in the period (the candidates for a missing posting). */
  private async *recordsDatedIn(
    db: TransactionClient,
    input: PayoutReportInput,
  ): AsyncGenerator<ReportRecord[]> {
    const during = { gte: input.from, lte: input.to };
    let cursor: string | undefined;
    for (;;) {
      const rows: PayoutLinks[] = await db.settlementPayout.findMany({
        where: {
          marketId: input.marketId,
          ledgerTransactionId: { not: null },
          OR: [{ outcomeAt: during }, { returnedAt: during }],
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: PAYOUT_LINKS,
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      yield rows.flatMap(recordsOfPayout);
      if (rows.length < BATCH) break;
      cursor = rows.at(-1)?.id;
    }
    cursor = undefined;
    for (;;) {
      const rows: CollectionLinks[] = await db.settlementCollection.findMany({
        where: {
          statement: { marketId: input.marketId },
          ledgerTransactionId: { not: null },
          decidedAt: during,
          ...(cursor ? { id: { gt: cursor } } : {}),
        },
        select: COLLECTION_LINKS,
        orderBy: { id: 'asc' },
        take: BATCH,
      });
      yield rows.flatMap(recordsOfCollection);
      if (rows.length < BATCH) break;
      cursor = rows.at(-1)?.id;
    }
  }

  /** What is on its way right now, from settlement rows. */
  async inFlight(marketId: string) {
    return this.prisma.$transaction(async (tx) => {
      const scope = await resolveReportScope(tx, { marketId });
      const payouts = await tx.$queryRaw<{ status: string; n: number; amount: string }[]>`
        SELECT p.status, COUNT(*)::int AS n, SUM(p.amount_minor)::text AS amount
        FROM settlement_payouts p
        WHERE p.market_id = ${marketId}::uuid AND p.status = ANY(${[...IN_FLIGHT]}::text[])
        GROUP BY p.status`;
      const [statements] = await tx.$queryRaw<
        {
          pending: number;
          payable_count: number;
          payable: string;
          receivable_count: number;
          receivable: string;
        }[]
      >`
        SELECT COUNT(*) FILTER (WHERE s.status = 'PENDING_APPROVAL')::int AS pending,
          COUNT(*) FILTER (WHERE s.payable_minor > s.paid_minor AND ${HOLDS_OUTSTANDING})::int
            AS payable_count,
          COALESCE(SUM(s.payable_minor - s.paid_minor)
            FILTER (WHERE s.payable_minor > s.paid_minor AND ${HOLDS_OUTSTANDING}), 0)::text
            AS payable,
          COUNT(*) FILTER (WHERE s.receivable_minor > s.collected_minor AND ${HOLDS_OUTSTANDING})::int
            AS receivable_count,
          COALESCE(SUM(s.receivable_minor - s.collected_minor)
            FILTER (WHERE s.receivable_minor > s.collected_minor AND ${HOLDS_OUTSTANDING}), 0)::text
            AS receivable
        FROM settlement_statements s WHERE s.market_id = ${marketId}::uuid`;
      const [collections] = await tx.$queryRaw<{ n: number; amount: string }[]>`
        SELECT COUNT(*)::int AS n, COALESCE(SUM(c.amount_minor), 0)::text AS amount
        FROM settlement_collections c
        JOIN settlement_statements s ON s.id = c.statement_id
        WHERE s.market_id = ${marketId}::uuid AND c.status = 'RECORDED'`;
      const cases = await tx.$queryRaw<{ kind: string; n: number; escalated: number }[]>`
        SELECT c.kind, COUNT(*)::int AS n,
          COUNT(*) FILTER (WHERE c.escalated_at IS NOT NULL)::int AS escalated
        FROM settlement_payout_cases c
        JOIN settlement_payouts p ON p.id = c.payout_id
        WHERE p.market_id = ${marketId}::uuid AND c.status = 'OPEN'
        GROUP BY c.kind ORDER BY c.kind`;
      const byStatus = new Map(payouts.map((p) => [p.status, p]));
      return {
        ...scope,
        asOf: new Date().toISOString(),
        payouts: IN_FLIGHT.map((status) => ({
          status,
          count: byStatus.get(status)?.n ?? 0,
          amountMinor: byStatus.get(status)?.amount ?? '0',
        })),
        statements: {
          pendingApprovalCount: statements!.pending,
          payable: { count: statements!.payable_count, amountMinor: statements!.payable },
          receivable: { count: statements!.receivable_count, amountMinor: statements!.receivable },
        },
        collections: { count: collections!.n, amountMinor: collections!.amount },
        cases: cases.map((c) => ({ kind: c.kind, count: c.n, escalated: c.escalated })),
        escalatedCaseCount: cases.reduce((sum, c) => sum + c.escalated, 0),
      };
    }, SNAPSHOT);
  }
}
