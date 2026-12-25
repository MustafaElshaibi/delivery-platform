import { Injectable } from '@nestjs/common';
import { Prisma, type SettlementRun } from '../../../generated/prisma/client.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { csvRow, formatMinor, PartyNames } from '../../ledger/ledger.public.js';
import {
  PARTY_VISIBLE_STATUSES,
  type PartyType,
  type StatementStatus,
  type Stream,
} from '../domain/statement.js';
import { PayoutWaiting } from './payout-waiting.service.js';
import { statementNotFound } from './statement-lock.js';
import { OrderParties } from '../../ordering/ordering.public.js';

export const DEFAULT_PAGE = 50;
export const MAX_PAGE = 200;
const CSV_PAGE = 1000;

export interface Page {
  cursor?: string;
  limit?: number;
}
export interface LinePage {
  afterLine?: number;
  limit?: number;
}
export interface StatementFilter extends Page {
  marketId?: string;
  stream?: string;
  status?: string;
  partyId?: string;
  runId?: string;
}

interface StatementRow {
  id: string;
  run_id: string;
  stream: string;
  party_type: string;
  party_id: string;
  market_id: string;
  currency: string;
  exponent: number;
  period_start: Date | null;
  period_end: Date;
  status: StatementStatus;
  brought_forward_minor: bigint;
  period_net_minor: bigint;
  net_minor: bigint;
  payable_minor: bigint;
  receivable_minor: bigint;
  reserved_minor: bigint;
  paid_minor: bigint;
  collected_minor: bigint;
  content_hash: string;
  line_count: number;
  submitted_by: string | null;
  submitted_at: Date | null;
  approved_by: string | null;
  approved_at: Date | null;
  carried_to_statement_id: string | null;
  voided_by: string | null;
  void_reason: string | null;
  returned_reason: string | null;
  version: number;
  created_at: Date;
}

// period_start is `-infinity` for a first statement, which a JavaScript Date cannot hold.
const SELECT_STATEMENT = Prisma.sql`
  SELECT s.id::text AS id, s.run_id::text AS run_id, s.stream, s.party_type,
    s.party_id::text AS party_id, s.market_id::text AS market_id, s.currency, c.exponent,
    NULLIF(s.period_start, '-infinity') AS period_start, s.period_end, s.status,
    s.brought_forward_minor, s.period_net_minor, s.net_minor, s.payable_minor,
    s.receivable_minor, s.reserved_minor, s.paid_minor, s.collected_minor, s.content_hash,
    s.line_count, s.submitted_by::text AS submitted_by, s.submitted_at,
    s.approved_by::text AS approved_by, s.approved_at,
    s.carried_to_statement_id::text AS carried_to_statement_id, s.voided_by::text AS voided_by,
    s.void_reason, s.returned_reason, s.version, s.created_at
  FROM settlement_statements s JOIN currencies c ON c.code = s.currency`;

/** When a statement row may be paid (D-074l). */
type Waits = (r: StatementRow) => Date | null;

/** What both the party and finance see. */
function partyStatementView(r: StatementRow, waits: Waits) {
  return {
    id: r.id,
    stream: r.stream,
    marketId: r.market_id,
    currency: r.currency,
    exponent: r.exponent,
    periodStart: r.period_start?.toISOString() ?? null,
    periodEnd: r.period_end.toISOString(),
    payableFrom: waits(r)?.toISOString() ?? null,
    status: r.status,
    broughtForwardMinor: r.brought_forward_minor.toString(),
    periodNetMinor: r.period_net_minor.toString(),
    netMinor: r.net_minor.toString(),
    payableMinor: r.payable_minor.toString(),
    receivableMinor: r.receivable_minor.toString(),
    paidMinor: r.paid_minor.toString(),
    collectedMinor: r.collected_minor.toString(),
    lineCount: r.line_count,
    approvedAt: r.approved_at?.toISOString() ?? null,
    createdAt: r.created_at.toISOString(),
  };
}

/** The finance view adds who did what, and the hash and version later actions are bound to. */
function statementView(r: StatementRow, names: ReadonlyMap<string, string>, waits: Waits) {
  return {
    ...partyStatementView(r, waits),
    runId: r.run_id,
    partyType: r.party_type,
    partyId: r.party_id,
    partyName: PartyNames.nameOf(names, { partyType: r.party_type, partyId: r.party_id }),
    reservedMinor: r.reserved_minor.toString(),
    contentHash: r.content_hash,
    version: r.version,
    submittedBy: r.submitted_by,
    submittedAt: r.submitted_at?.toISOString() ?? null,
    approvedBy: r.approved_by,
    carriedToStatementId: r.carried_to_statement_id,
    voidedBy: r.voided_by,
    voidReason: r.void_reason,
    returnedReason: r.returned_reason,
  };
}
export type StatementView = ReturnType<typeof statementView>;

const runView = (r: SettlementRun) => ({
  id: r.id,
  marketId: r.marketId,
  stream: r.stream,
  cutoffAt: r.cutoffAt.toISOString(),
  trigger: r.trigger,
  requestedBy: r.requestedBy,
  status: r.status,
  statementCount: r.statementCount,
  skippedPartyIds: r.skipped as string[],
  createdAt: r.createdAt.toISOString(),
});

const pageSize = (limit: number | undefined) => Math.min(limit ?? DEFAULT_PAGE, MAX_PAGE);

/** Read-only statement and run queries. Callers enforce who may see which party. */
@Injectable()
export class SettlementReadService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly partyNames: PartyNames,
    private readonly waiting: PayoutWaiting,
    private readonly orderRefs: OrderParties,
  ) {}

  /** One policy read per market and stream on the page. */
  private async waits(rows: StatementRow[]): Promise<Waits> {
    const rules = new Map<string, (periodEnd: Date) => Date | null>();
    for (const r of rows) {
      const key = `${r.stream} ${r.market_id}`;
      if (!rules.has(key)) {
        rules.set(key, await this.waiting.rule(r.stream as Stream, r.market_id));
      }
    }
    return (r) => rules.get(`${r.stream} ${r.market_id}`)!(r.period_end);
  }

  private named(rows: StatementRow[]) {
    return this.partyNames.lookup(
      rows.map((r) => ({ partyType: r.party_type, partyId: r.party_id })),
    );
  }

  async runs(filter: Page & { marketId?: string; stream?: string }) {
    const limit = pageSize(filter.limit);
    const rows = await this.prisma.settlementRun.findMany({
      where: {
        marketId: filter.marketId,
        stream: filter.stream,
        ...(filter.cursor ? { id: { lt: filter.cursor } } : {}),
      },
      orderBy: { id: 'desc' },
      take: limit + 1,
    });
    const items = rows.slice(0, limit).map(runView);
    return { items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  async run(id: string) {
    const run = await this.prisma.settlementRun.findUnique({ where: { id } });
    if (!run) throw new DomainError('NOT_FOUND', 'SETTLEMENT_RUN_NOT_FOUND', 'Run not found.');
    return runView(run);
  }

  async statements(filter: StatementFilter) {
    const page = await this.query(filter, [
      filter.marketId ? Prisma.sql`s.market_id = ${filter.marketId}::uuid` : null,
      filter.stream ? Prisma.sql`s.stream = ${filter.stream}` : null,
      filter.status ? Prisma.sql`s.status = ${filter.status}` : null,
      filter.partyId ? Prisma.sql`s.party_id = ${filter.partyId}::uuid` : null,
      filter.runId ? Prisma.sql`s.run_id = ${filter.runId}::uuid` : null,
    ]);
    const names = await this.named(page.rows);
    const waits = await this.waits(page.rows);
    return {
      items: page.rows.map((row) => statementView(row, names, waits)),
      nextCursor: page.nextCursor,
    };
  }

  async statement(id: string): Promise<StatementView> {
    const row = await this.one([Prisma.sql`s.id = ${id}::uuid`]);
    return statementView(row, await this.named([row]), await this.waits([row]));
  }

  /** A party's own statements, only those that can no longer change. */
  async partyStatements(partyType: PartyType, partyId: string, page: Page) {
    const found = await this.query(page, this.ownedBy(partyType, partyId));
    const waits = await this.waits(found.rows);
    return {
      items: found.rows.map((row) => partyStatementView(row, waits)),
      nextCursor: found.nextCursor,
    };
  }

  /** 404 for another party's statement and for one still in draft: no existence leak. */
  async partyStatement(partyType: PartyType, partyId: string, id: string, lines: LinePage) {
    const row = await this.one([
      Prisma.sql`s.id = ${id}::uuid`,
      ...this.ownedBy(partyType, partyId),
    ]);
    return {
      statement: partyStatementView(row, await this.waits([row])),
      ...(await this.linePage(row, lines)),
    };
  }

  /** The orders whose cash collection a statement's lines cover (its completed cash orders). */
  async cashOrderIds(statementId: string): Promise<string[]> {
    const rows = await this.prisma.settlementStatementLine.findMany({
      where: { statementId, kind: 'cash.delivery_collected', orderId: { not: null } },
      select: { orderId: true },
      distinct: ['orderId'],
    });
    return rows.flatMap((r) => (r.orderId ? [r.orderId] : []));
  }

  async lines(statementId: string, page: LinePage) {
    return this.linePage(await this.one([Prisma.sql`s.id = ${statementId}::uuid`]), page);
  }

  /** Resolves the statement before streaming, so a 404 is still a normal error response. */
  async linesCsv(statementId: string): Promise<AsyncGenerator<string>> {
    return this.csvRows(await this.one([Prisma.sql`s.id = ${statementId}::uuid`]));
  }

  private ownedBy(partyType: PartyType, partyId: string): Prisma.Sql[] {
    return [
      Prisma.sql`s.party_type = ${partyType}`,
      Prisma.sql`s.party_id = ${partyId}::uuid`,
      Prisma.sql`s.status = ANY(${[...PARTY_VISIBLE_STATUSES]}::text[])`,
    ];
  }

  private async query(page: Page, conditions: (Prisma.Sql | null)[]) {
    const limit = pageSize(page.limit);
    const where = [
      ...conditions.filter((c): c is Prisma.Sql => c !== null),
      page.cursor ? Prisma.sql`s.id < ${page.cursor}::uuid` : Prisma.sql`TRUE`,
    ];
    const rows = await this.prisma.$queryRaw<StatementRow[]>`
      ${SELECT_STATEMENT} WHERE ${Prisma.join(where, ' AND ')}
      ORDER BY s.id DESC LIMIT ${limit + 1}`;
    const items = rows.slice(0, limit);
    return { rows: items, nextCursor: rows.length > limit ? (items.at(-1)?.id ?? null) : null };
  }

  private async one(conditions: Prisma.Sql[]): Promise<StatementRow> {
    const [row] = (await this.query({ limit: 1 }, conditions)).rows;
    if (!row) throw statementNotFound();
    return row;
  }

  private async linePage(statement: StatementRow, page: LinePage) {
    const limit = pageSize(page.limit);
    const found = await this.lineRows(statement, page.afterLine ?? 0, limit + 1);
    const lines = found.slice(0, limit);
    return {
      lines,
      nextAfterLine: found.length > limit ? (lines.at(-1)?.lineNo ?? null) : null,
    };
  }

  private async lineRows(statement: StatementRow, afterLine: number, take: number) {
    const rows = await this.prisma.settlementStatementLine.findMany({
      where: { statementId: statement.id, lineNo: { gt: afterLine } },
      orderBy: { lineNo: 'asc' },
      take,
    });
    const numbers = await this.orderRefs.numbers(rows.map((l) => l.orderId));
    return rows.map((l) => ({
      lineNo: l.lineNo,
      lineType: l.lineType,
      ledgerEntryId: l.ledgerEntryId,
      ledgerTransactionId: l.ledgerTransactionId,
      occurredAt: l.occurredAt?.toISOString() ?? null,
      // A late-committing entry: it happened before this period but no earlier statement saw it.
      postedBeforePeriod:
        l.occurredAt !== null &&
        statement.period_start !== null &&
        l.occurredAt <= statement.period_start,
      kind: l.kind,
      sourceType: l.sourceType,
      sourceId: l.sourceId,
      orderId: l.orderId,
      orderNumber: l.orderId ? (numbers.get(l.orderId) ?? null) : null,
      accountCode: l.accountCode,
      side: l.side,
      amountMinor: l.amountMinor.toString(),
      effectMinor: l.effectMinor.toString(),
      carriedFromStatementId: l.carriedFromStatementId,
    }));
  }

  private async *csvRows(statement: StatementRow): AsyncGenerator<string> {
    const money = (minor: string) => [minor, formatMinor(BigInt(minor), statement.exponent)];
    yield csvRow([
      'line_no',
      'line_type',
      'occurred_at',
      'account_code',
      'kind',
      'source_type',
      'source_id',
      'order_id',
      'order_number',
      'ledger_entry_id',
      'side',
      'amount_minor',
      'amount',
      'effect_minor',
      'effect',
      'currency',
    ]);
    let afterLine = 0;
    for (;;) {
      const lines = await this.lineRows(statement, afterLine, CSV_PAGE);
      for (const l of lines) {
        yield csvRow([
          String(l.lineNo),
          l.lineType,
          l.occurredAt ?? '',
          l.accountCode,
          l.kind ?? '',
          l.sourceType ?? '',
          l.sourceId ?? '',
          l.orderId ?? '',
          l.orderNumber ?? '',
          l.ledgerEntryId ?? '',
          l.side,
          ...money(l.amountMinor),
          ...money(l.effectMinor),
          statement.currency,
        ]);
      }
      const last = lines.at(-1);
      if (!last || lines.length < CSV_PAGE) return;
      afterLine = last.lineNo;
    }
  }
}
