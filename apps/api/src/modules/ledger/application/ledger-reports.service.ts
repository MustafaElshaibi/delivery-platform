import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { catalogueAccount } from '../domain/account-catalogue.js';
import {
  clampPageSize,
  decodeCursor,
  encodeCursor,
  type EntryCursor,
  normalBalance,
  validateReportRange,
} from '../domain/ledger-report-params.js';
import { csvRow, formatMinor } from '../domain/report-format.js';

/**
 * Read-only ledger reports (T-SETTLEMENT-001). Never writes to ledger tables and never sums across
 * markets or currencies: every report is scoped to one market and its single currency. Time is the
 * transaction occurrence time; both range ends are inclusive, so a closing balance equals the trial
 * balance at the same instant.
 */

export const BALANCE_REPORTS = {
  custody: { codes: ['courier_cash_in_hand'] },
  receivables: { codes: ['merchant_receivable', 'courier_receivable'] },
  payables: { codes: ['merchant_payable', 'courier_payable', 'refunds_payable'] },
} as const;
export type BalanceReportKind = keyof typeof BALANCE_REPORTS;

/** Suspense and cash discrepancy accounts of the D-012 chart. */
export const SUSPENSE_CODES = [
  'cash_collection_suspense',
  'cash_remittance_suspense',
  'cash_overpayment_suspense',
  'expense_cash_loss',
] as const;

export type PartyType = 'MERCHANT' | 'COURIER';

export interface ReportScope {
  marketId: string;
  /** Optional: a market has exactly one currency; when given it must match. */
  currency?: string;
}
interface Scope {
  marketId: string;
  currency: string;
  exponent: number;
}
export interface RangeInput extends ReportScope {
  from: Date;
  to: Date;
}
export interface PageInput {
  cursor?: string;
  limit?: number;
}

interface AccountRow {
  id: string;
  code: string;
  owner_type: string;
  owner_id: string | null;
  normal_side: string;
  open_debit: bigint;
  open_credit: bigint;
  period_debit: bigint;
  period_credit: bigint;
}
interface EntryRow {
  entry_id: string;
  account_id: string;
  code: string;
  transaction_id: string;
  occurred_at: Date;
  kind: string;
  source_type: string;
  source_id: string;
  description: string | null;
  direction: string;
  amount_minor: bigint;
  running: bigint;
}
interface BalanceRow {
  id: string;
  code: string;
  owner_type: string;
  owner_id: string | null;
  normal_side: string;
  debit_minor: bigint;
  credit_minor: bigint;
}

const CSV_PAGE = 1000;

function accountView(row: {
  id: string;
  code: string;
  owner_type: string;
  owner_id: string | null;
  normal_side: string;
}) {
  const def = catalogueAccount(row.code);
  return {
    accountId: row.id,
    code: row.code,
    nameEn: def?.nameEn ?? row.code,
    nameAr: def?.nameAr ?? row.code,
    type: def?.type ?? null,
    ownerType: row.owner_type,
    ownerId: row.owner_id,
    normalSide: row.normal_side,
  };
}

function summaryView(row: AccountRow) {
  const opening = normalBalance(row.normal_side, row.open_debit, row.open_credit);
  const closing = normalBalance(
    row.normal_side,
    row.open_debit + row.period_debit,
    row.open_credit + row.period_credit,
  );
  return {
    ...accountView(row),
    openingMinor: opening.toString(),
    periodDebitMinor: row.period_debit.toString(),
    periodCreditMinor: row.period_credit.toString(),
    closingMinor: closing.toString(),
    // Closing debit minus credit: positive means the owner owes the platform.
    closingNetDebitMinor: (
      row.open_debit +
      row.period_debit -
      row.open_credit -
      row.period_credit
    ).toString(),
  };
}
export type AccountSummary = ReturnType<typeof summaryView>;

function entryView(row: EntryRow) {
  const debit = row.direction === 'DEBIT';
  return {
    entryId: row.entry_id,
    accountId: row.account_id,
    accountCode: row.code,
    transactionId: row.transaction_id,
    occurredAt: row.occurred_at.toISOString(),
    kind: row.kind,
    sourceType: row.source_type,
    sourceId: row.source_id,
    description: row.description,
    direction: row.direction,
    debitMinor: debit ? row.amount_minor.toString() : '0',
    creditMinor: debit ? '0' : row.amount_minor.toString(),
    runningBalanceMinor: row.running.toString(),
  };
}
export type EntryLine = ReturnType<typeof entryView>;

const money = (minor: string, exponent: number) => [minor, formatMinor(BigInt(minor), exponent)];

@Injectable()
export class LedgerReportsService {
  constructor(private readonly prisma: PrismaService) {}

  private async scope(input: ReportScope): Promise<Scope> {
    const market = await this.prisma.market.findUnique({
      where: { id: input.marketId },
      select: { currencyCode: true, currency: { select: { exponent: true } } },
    });
    if (!market || (input.currency !== undefined && market.currencyCode !== input.currency)) {
      throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market and currency not found.');
    }
    return {
      marketId: input.marketId,
      currency: market.currencyCode,
      exponent: market.currency.exponent,
    };
  }

  // --- shared queries -------------------------------------------------------------------------

  private summaries(ids: string[], from: Date, to: Date): Promise<AccountRow[]> {
    if (ids.length === 0) return Promise.resolve([]);
    return this.prisma.$queryRaw<AccountRow[]>`
      SELECT a.id::text AS id, a.code, a.owner_type::text AS owner_type, a.owner_id::text AS owner_id,
        a.normal_side::text AS normal_side,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.occurred_at < ${from}), 0)::bigint AS open_debit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.occurred_at < ${from}), 0)::bigint AS open_credit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.occurred_at >= ${from}), 0)::bigint AS period_debit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.occurred_at >= ${from}), 0)::bigint AS period_credit
      FROM ledger_accounts a
      LEFT JOIN ledger_entries e ON e.account_id = a.id
      LEFT JOIN ledger_transactions t ON t.id = e.transaction_id AND t.occurred_at <= ${to}
      WHERE a.id = ANY(${ids}::uuid[])
      GROUP BY a.id ORDER BY a.code, a.owner_id NULLS FIRST, a.id`;
  }

  /** Keyset page ordered by (occurred_at, entry id). Running balance is on the account's normal side. */
  private async entriesPage(
    ids: string[],
    from: Date,
    to: Date,
    cursor: EntryCursor | undefined,
    limit: number,
  ) {
    if (ids.length === 0) return { entries: [] as EntryLine[], nextCursor: null };
    const cursorTime = cursor ? new Date(cursor.t) : null;
    const cursorId = cursor?.id ?? null;
    const rows = await this.prisma.$queryRaw<EntryRow[]>`
      WITH run AS (
        SELECT e.id::text AS entry_id, e.account_id::text AS account_id, a.code,
          t.id::text AS transaction_id, t.occurred_at, t.kind, t.source_type, t.source_id, t.description,
          e.direction::text AS direction, e.amount_minor,
          SUM(CASE WHEN e.direction = a.normal_side THEN e.amount_minor ELSE -e.amount_minor END)
            OVER (PARTITION BY e.account_id ORDER BY t.occurred_at, e.id)::bigint AS running
        FROM ledger_entries e
        JOIN ledger_accounts a ON a.id = e.account_id
        JOIN ledger_transactions t ON t.id = e.transaction_id
        WHERE e.account_id = ANY(${ids}::uuid[]) AND t.occurred_at <= ${to}
      )
      SELECT * FROM run
      WHERE occurred_at >= ${from}
        AND (${cursorTime}::timestamptz IS NULL
             OR (occurred_at, entry_id::uuid) > (${cursorTime}::timestamptz, ${cursorId}::uuid))
      ORDER BY occurred_at, entry_id::uuid
      LIMIT ${limit + 1}`;
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    return {
      entries: page.map(entryView),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ t: last.occurred_at.toISOString(), id: last.entry_id })
          : null,
    };
  }

  private async *entryCsv(
    scope: Scope,
    accounts: AccountRow[],
    from: Date,
    to: Date,
  ): AsyncGenerator<string> {
    const x = scope.exponent;
    const header = ['row_type', 'account_code', 'owner_type', 'owner_id', 'entry_id'];
    yield csvRow([
      ...header,
      'transaction_id',
      'occurred_at',
      'kind',
      'source_type',
      'source_id',
      'description',
      'debit_minor',
      'debit',
      'credit_minor',
      'credit',
      'running_balance_minor',
      'running_balance',
    ]);
    const blank = (n: number) => Array.from({ length: n }, () => '');
    for (const row of accounts) {
      const s = summaryView(row);
      yield csvRow([
        'OPENING',
        row.code,
        row.owner_type,
        row.owner_id ?? '',
        ...blank(7),
        '',
        '',
        '',
        '',
        ...money(s.openingMinor, x),
      ]);
    }
    const ids = accounts.map((a) => a.id);
    let cursor: EntryCursor | undefined;
    while (ids.length > 0) {
      const page = await this.entriesPage(ids, from, to, cursor, CSV_PAGE);
      for (const entry of page.entries) {
        const row = accounts.find((a) => a.id === entry.accountId);
        yield csvRow([
          'ENTRY',
          entry.accountCode,
          row?.owner_type ?? '',
          row?.owner_id ?? '',
          entry.entryId,
          entry.transactionId,
          entry.occurredAt,
          entry.kind,
          entry.sourceType,
          entry.sourceId,
          entry.description ?? '',
          ...money(entry.debitMinor, x),
          ...money(entry.creditMinor, x),
          ...money(entry.runningBalanceMinor, x),
        ]);
      }
      if (!page.nextCursor) break;
      cursor = decodeCursor(page.nextCursor);
    }
    for (const row of accounts) {
      const s = summaryView(row);
      yield csvRow([
        'CLOSING',
        row.code,
        row.owner_type,
        row.owner_id ?? '',
        ...blank(7),
        ...money(s.periodDebitMinor, x),
        ...money(s.periodCreditMinor, x),
        ...money(s.closingMinor, x),
      ]);
    }
  }

  private async *summaryCsv(scope: Scope, accounts: AccountRow[]): AsyncGenerator<string> {
    const x = scope.exponent;
    yield csvRow([
      'row_type',
      'account_code',
      'owner_type',
      'owner_id',
      'opening_minor',
      'opening',
      'debit_minor',
      'debit',
      'credit_minor',
      'credit',
      'closing_minor',
      'closing',
    ]);
    let net = 0n;
    for (const row of accounts) {
      const s = summaryView(row);
      net += BigInt(s.closingNetDebitMinor);
      yield csvRow([
        'ACCOUNT',
        row.code,
        row.owner_type,
        row.owner_id ?? '',
        ...money(s.openingMinor, x),
        ...money(s.periodDebitMinor, x),
        ...money(s.periodCreditMinor, x),
        ...money(s.closingMinor, x),
      ]);
    }
    yield csvRow(['NET_POSITION', '', '', '', '', '', '', '', '', '', ...money(net.toString(), x)]);
  }

  // --- account statement ----------------------------------------------------------------------

  private async resolveAccount(
    scope: Scope,
    ref: { accountId?: string; code?: string; ownerId?: string },
  ) {
    if ((ref.accountId === undefined) === (ref.code === undefined)) {
      throw new DomainError(
        'INVALID_INPUT',
        'LEDGER_REPORT_ACCOUNT_REQUIRED',
        'Give either accountId or code.',
      );
    }
    const account = await this.prisma.ledgerAccount.findFirst({
      where: {
        marketId: scope.marketId,
        currency: scope.currency,
        ...(ref.accountId
          ? { id: ref.accountId }
          : { code: ref.code, ownerId: ref.ownerId ?? null }),
      },
      select: { id: true },
    });
    if (!account) {
      throw new DomainError('NOT_FOUND', 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
    }
    return account.id;
  }

  async accountStatement(
    input: RangeInput & PageInput & { accountId?: string; code?: string; ownerId?: string },
  ) {
    validateReportRange(input.from, input.to);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const scope = await this.scope(input);
    const id = await this.resolveAccount(scope, input);
    const [account] = await this.summaries([id], input.from, input.to);
    if (!account) {
      throw new DomainError('NOT_FOUND', 'LEDGER_ACCOUNT_NOT_FOUND', 'Ledger account not found.');
    }
    const page = await this.entriesPage(
      [id],
      input.from,
      input.to,
      cursor,
      clampPageSize(input.limit),
    );
    return {
      ...this.header(scope, input.from, input.to),
      account: summaryView(account),
      entries: page.entries,
      nextCursor: page.nextCursor,
    };
  }

  async accountStatementCsv(
    input: RangeInput & { accountId?: string; code?: string; ownerId?: string },
  ): Promise<AsyncGenerator<string>> {
    validateReportRange(input.from, input.to);
    const scope = await this.scope(input);
    const id = await this.resolveAccount(scope, input);
    const accounts = await this.summaries([id], input.from, input.to);
    return this.entryCsv(scope, accounts, input.from, input.to);
  }

  // --- merchant and courier statements --------------------------------------------------------

  private async partyAccounts(
    scope: Scope,
    ownerType: PartyType,
    ownerId: string,
    from: Date,
    to: Date,
  ) {
    const owned = await this.prisma.ledgerAccount.findMany({
      where: { marketId: scope.marketId, currency: scope.currency, ownerType, ownerId },
      select: { id: true },
    });
    return this.summaries(
      owned.map((a) => a.id),
      from,
      to,
    );
  }

  async partyStatement(ownerType: PartyType, ownerId: string, input: RangeInput) {
    validateReportRange(input.from, input.to);
    const scope = await this.scope(input);
    const rows = await this.partyAccounts(scope, ownerType, ownerId, input.from, input.to);
    const net = rows.reduce(
      (sum, r) => sum + r.open_debit + r.period_debit - r.open_credit - r.period_credit,
      0n,
    );
    return {
      ...this.header(scope, input.from, input.to),
      ownerType,
      ownerId,
      accounts: rows.map(summaryView),
      // Positive: the party owes the platform. Negative: the platform owes the party.
      netPositionMinor: net.toString(),
    };
  }

  async partyStatementCsv(
    ownerType: PartyType,
    ownerId: string,
    input: RangeInput,
  ): Promise<AsyncGenerator<string>> {
    validateReportRange(input.from, input.to);
    const scope = await this.scope(input);
    const rows = await this.partyAccounts(scope, ownerType, ownerId, input.from, input.to);
    return this.summaryCsv(scope, rows);
  }

  // --- balances as of a date (custody, receivables, payables) ---------------------------------

  async balances(
    kind: BalanceReportKind,
    input: ReportScope &
      PageInput & { asOf: Date; ownerId?: string; ownerType?: string; includeZero?: boolean },
  ) {
    const scope = await this.scope(input);
    const afterId = input.cursor ? decodeCursor(input.cursor).id : null;
    const limit = clampPageSize(input.limit);
    const rows = await this.balanceRows(kind, scope, input, afterId, limit + 1);
    const page = rows.slice(0, limit);
    const last = page.at(-1);
    const totals = await this.balanceTotals(kind, scope, input);
    return {
      marketId: scope.marketId,
      currency: scope.currency,
      exponent: scope.exponent,
      asOf: input.asOf.toISOString(),
      items: page.map((r) => this.balanceView(r)),
      nextCursor:
        rows.length > limit && last
          ? encodeCursor({ t: new Date(0).toISOString(), id: last.id })
          : null,
      ...totals,
    };
  }

  private balanceView(r: BalanceRow) {
    return {
      ...accountView(r),
      debitMinor: r.debit_minor.toString(),
      creditMinor: r.credit_minor.toString(),
      balanceMinor: normalBalance(r.normal_side, r.debit_minor, r.credit_minor).toString(),
    };
  }

  private balanceRows(
    kind: BalanceReportKind,
    scope: Scope,
    input: { asOf: Date; ownerId?: string; ownerType?: string; includeZero?: boolean },
    afterId: string | null,
    take: number,
  ) {
    const codes = [...BALANCE_REPORTS[kind].codes];
    return this.prisma.$queryRaw<BalanceRow[]>`
      WITH bal AS (
        SELECT a.id::text AS id, a.code, a.owner_type::text AS owner_type, a.owner_id::text AS owner_id,
          a.normal_side::text AS normal_side,
          COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.id IS NOT NULL), 0)::bigint AS debit_minor,
          COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.id IS NOT NULL), 0)::bigint AS credit_minor
        FROM ledger_accounts a
        LEFT JOIN ledger_entries e ON e.account_id = a.id
        LEFT JOIN ledger_transactions t ON t.id = e.transaction_id AND t.occurred_at <= ${input.asOf}
        WHERE a.market_id = ${scope.marketId}::uuid AND a.currency = ${scope.currency}
          AND a.code = ANY(${codes}::text[])
          AND (${input.ownerId ?? null}::uuid IS NULL OR a.owner_id = ${input.ownerId ?? null}::uuid)
          AND (${input.ownerType ?? null}::text IS NULL OR a.owner_type::text = ${input.ownerType ?? null}::text)
        GROUP BY a.id
      )
      SELECT * FROM bal
      WHERE (${input.includeZero ?? false}::boolean OR debit_minor <> credit_minor)
        AND (${afterId}::uuid IS NULL OR id::uuid > ${afterId}::uuid)
      ORDER BY id::uuid LIMIT ${take}`;
  }

  private async balanceTotals(
    kind: BalanceReportKind,
    scope: Scope,
    input: { asOf: Date; ownerId?: string; ownerType?: string; includeZero?: boolean },
  ) {
    const codes = [...BALANCE_REPORTS[kind].codes];
    const [row] = await this.prisma.$queryRaw<
      { n: bigint; debit: bigint; credit: bigint; balance: bigint }[]
    >`
      WITH bal AS (
        SELECT a.normal_side,
          COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.id IS NOT NULL), 0)::bigint AS debit_minor,
          COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.id IS NOT NULL), 0)::bigint AS credit_minor
        FROM ledger_accounts a
        LEFT JOIN ledger_entries e ON e.account_id = a.id
        LEFT JOIN ledger_transactions t ON t.id = e.transaction_id AND t.occurred_at <= ${input.asOf}
        WHERE a.market_id = ${scope.marketId}::uuid AND a.currency = ${scope.currency}
          AND a.code = ANY(${codes}::text[])
          AND (${input.ownerId ?? null}::uuid IS NULL OR a.owner_id = ${input.ownerId ?? null}::uuid)
          AND (${input.ownerType ?? null}::text IS NULL OR a.owner_type::text = ${input.ownerType ?? null}::text)
        GROUP BY a.id
      )
      SELECT COUNT(*)::bigint AS n,
        COALESCE(SUM(debit_minor), 0)::bigint AS debit,
        COALESCE(SUM(credit_minor), 0)::bigint AS credit,
        COALESCE(SUM(CASE WHEN normal_side = 'DEBIT' THEN debit_minor - credit_minor
                          ELSE credit_minor - debit_minor END), 0)::bigint AS balance
      FROM bal WHERE ${input.includeZero ?? false}::boolean OR debit_minor <> credit_minor`;
    return {
      totalCount: Number(row?.n ?? 0n),
      totalDebitMinor: (row?.debit ?? 0n).toString(),
      totalCreditMinor: (row?.credit ?? 0n).toString(),
      totalBalanceMinor: (row?.balance ?? 0n).toString(),
    };
  }

  async balancesCsv(
    kind: BalanceReportKind,
    input: ReportScope & {
      asOf: Date;
      ownerId?: string;
      ownerType?: string;
      includeZero?: boolean;
    },
  ): Promise<AsyncGenerator<string>> {
    const scope = await this.scope(input);
    return this.balanceCsv(kind, scope, input);
  }

  private async *balanceCsv(
    kind: BalanceReportKind,
    scope: Scope,
    input: { asOf: Date; ownerId?: string; ownerType?: string; includeZero?: boolean },
  ): AsyncGenerator<string> {
    const x = scope.exponent;
    yield csvRow([
      'row_type',
      'account_code',
      'owner_type',
      'owner_id',
      'debit_minor',
      'debit',
      'credit_minor',
      'credit',
      'balance_minor',
      'balance',
    ]);
    let after: string | null = null;
    while (true) {
      const rows: BalanceRow[] = await this.balanceRows(kind, scope, input, after, CSV_PAGE);
      for (const r of rows) {
        const v = this.balanceView(r);
        yield csvRow([
          'ACCOUNT',
          v.code,
          v.ownerType,
          v.ownerId ?? '',
          ...money(v.debitMinor, x),
          ...money(v.creditMinor, x),
          ...money(v.balanceMinor, x),
        ]);
      }
      if (rows.length < CSV_PAGE) break;
      after = rows.at(-1)?.id ?? null;
    }
    const t = await this.balanceTotals(kind, scope, input);
    yield csvRow([
      'TOTAL',
      '',
      '',
      '',
      ...money(t.totalDebitMinor, x),
      ...money(t.totalCreditMinor, x),
      ...money(t.totalBalanceMinor, x),
    ]);
  }

  // --- suspense and cash discrepancy ----------------------------------------------------------

  private async suspenseAccounts(scope: Scope, from: Date, to: Date) {
    const found = await this.prisma.ledgerAccount.findMany({
      where: {
        marketId: scope.marketId,
        currency: scope.currency,
        code: { in: [...SUSPENSE_CODES] },
      },
      select: { id: true },
    });
    return this.summaries(
      found.map((a) => a.id),
      from,
      to,
    );
  }

  async suspense(input: RangeInput & PageInput) {
    validateReportRange(input.from, input.to);
    const cursor = input.cursor ? decodeCursor(input.cursor) : undefined;
    const scope = await this.scope(input);
    const rows = await this.suspenseAccounts(scope, input.from, input.to);
    const page = await this.entriesPage(
      rows.map((r) => r.id),
      input.from,
      input.to,
      cursor,
      clampPageSize(input.limit),
    );
    return {
      ...this.header(scope, input.from, input.to),
      accounts: rows.map(summaryView),
      entries: page.entries,
      nextCursor: page.nextCursor,
    };
  }

  async suspenseCsv(input: RangeInput): Promise<AsyncGenerator<string>> {
    validateReportRange(input.from, input.to);
    const scope = await this.scope(input);
    const rows = await this.suspenseAccounts(scope, input.from, input.to);
    return this.entryCsv(scope, rows, input.from, input.to);
  }

  private header(scope: Scope, from: Date, to: Date) {
    return {
      marketId: scope.marketId,
      currency: scope.currency,
      exponent: scope.exponent,
      from: from.toISOString(),
      to: to.toISOString(),
    };
  }
}
