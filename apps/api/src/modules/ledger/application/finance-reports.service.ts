import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type KindRow,
  type PositionRow,
  shapeFinancialPosition,
  shapeIncomeSummary,
  shapeMovements,
} from '../domain/finance-report-shaping.js';
import { validateReportRange } from '../domain/ledger-report-params.js';
import { csvRow, moneyCells } from '../domain/report-format.js';
import type { RangeInput } from './ledger-reports.service.js';
import { type ReportScope, resolveReportScope, type ResolvedScope } from './report-scope.js';

/** The posting rules are not reviewed by an accountant; principal-or-agent is open. */
const REVIEW_STATUS = 'DEVELOPMENT' as const;

interface KindSqlRow {
  code: string;
  owner_type: string;
  normal_side: string;
  kind: string;
  reversal: boolean;
  open_debit: string;
  open_credit: string;
  period_debit: string;
  period_credit: string;
  transaction_count: number;
}
interface PositionSqlRow {
  code: string;
  owner_type: string;
  normal_side: string;
  net_debit: string;
  debit_balances: string;
  credit_balances: string;
  owners_with_balance: number;
}

/**
 * Finance reports over immutable ledger rows (T-SETTLEMENT-005): one grouped query each, summed by
 * account code over every owner, for one market and its currency. Read-only. Time is the
 * transaction occurrence time and both range ends are inclusive, as in LedgerReportsService.
 * SUM is NUMERIC in PostgreSQL and is read as text into bigint: nothing passes through a number.
 */
@Injectable()
export class FinanceReportsService {
  constructor(private readonly prisma: PrismaService) {}

  async movements(input: RangeInput) {
    const { scope, rows } = await this.periodRows(input);
    return { ...this.periodHeader(scope, input), accounts: shapeMovements(rows) };
  }

  async incomeSummary(input: RangeInput) {
    const { scope, rows } = await this.periodRows(input);
    return {
      ...this.periodHeader(scope, input),
      reviewStatus: REVIEW_STATUS,
      ...shapeIncomeSummary(rows),
    };
  }

  async financialPosition(input: ReportScope & { asOf: Date }) {
    const scope = await resolveReportScope(this.prisma, input);
    const rows = await this.positionRows(scope, input.asOf);
    return {
      ...scope,
      asOf: input.asOf.toISOString(),
      reviewStatus: REVIEW_STATUS,
      ...shapeFinancialPosition(rows),
    };
  }

  async movementsCsv(input: RangeInput): Promise<AsyncGenerator<string>> {
    return movementRows(await this.movements(input));
  }

  async incomeSummaryCsv(input: RangeInput): Promise<AsyncGenerator<string>> {
    return incomeRows(await this.incomeSummary(input));
  }

  async financialPositionCsv(input: ReportScope & { asOf: Date }): Promise<AsyncGenerator<string>> {
    return positionCsvRows(await this.financialPosition(input));
  }

  private periodHeader(scope: ResolvedScope, input: RangeInput) {
    return { ...scope, from: input.from.toISOString(), to: input.to.toISOString() };
  }

  private async periodRows(input: RangeInput) {
    validateReportRange(input.from, input.to);
    const scope = await resolveReportScope(this.prisma, input);
    const { from, to } = input;
    const found = await this.prisma.$queryRaw<KindSqlRow[]>`
      SELECT a.code, min(a.owner_type::text) AS owner_type, min(a.normal_side::text) AS normal_side,
        COALESCE(r.kind, t.kind) AS kind, (t.reverses_id IS NOT NULL) AS reversal,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.occurred_at < ${from}), 0)::text AS open_debit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.occurred_at < ${from}), 0)::text AS open_credit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'DEBIT' AND t.occurred_at >= ${from}), 0)::text AS period_debit,
        COALESCE(SUM(e.amount_minor) FILTER (WHERE e.direction = 'CREDIT' AND t.occurred_at >= ${from}), 0)::text AS period_credit,
        COUNT(DISTINCT t.id) FILTER (WHERE t.occurred_at >= ${from})::int AS transaction_count
      FROM ledger_accounts a
      JOIN ledger_entries e ON e.account_id = a.id
      JOIN ledger_transactions t ON t.id = e.transaction_id
      LEFT JOIN ledger_transactions r ON r.id = t.reverses_id
      WHERE a.market_id = ${scope.marketId}::uuid AND a.currency = ${scope.currency}
        AND t.occurred_at <= ${to}
      GROUP BY a.code, COALESCE(r.kind, t.kind), (t.reverses_id IS NOT NULL)
      ORDER BY a.code, kind, reversal`;
    const rows: KindRow[] = found.map((r) => ({
      code: r.code,
      ownerType: r.owner_type,
      normalSide: r.normal_side,
      kind: r.kind,
      reversal: r.reversal,
      openDebit: BigInt(r.open_debit),
      openCredit: BigInt(r.open_credit),
      periodDebit: BigInt(r.period_debit),
      periodCredit: BigInt(r.period_credit),
      transactionCount: r.transaction_count,
    }));
    return { scope, rows };
  }

  private async positionRows(scope: ResolvedScope, asOf: Date): Promise<PositionRow[]> {
    const found = await this.prisma.$queryRaw<PositionSqlRow[]>`
      WITH bal AS (
        SELECT a.code, a.owner_type::text AS owner_type, a.normal_side::text AS normal_side,
          SUM(CASE WHEN e.direction = 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END) AS net_debit
        FROM ledger_accounts a
        JOIN ledger_entries e ON e.account_id = a.id
        JOIN ledger_transactions t ON t.id = e.transaction_id
        WHERE a.market_id = ${scope.marketId}::uuid AND a.currency = ${scope.currency}
          AND t.occurred_at <= ${asOf}
        GROUP BY a.id
      )
      SELECT code, min(owner_type) AS owner_type, min(normal_side) AS normal_side,
        SUM(net_debit)::text AS net_debit,
        SUM(GREATEST(net_debit, 0))::text AS debit_balances,
        SUM(GREATEST(-net_debit, 0))::text AS credit_balances,
        COUNT(*) FILTER (WHERE net_debit <> 0)::int AS owners_with_balance
      FROM bal GROUP BY code ORDER BY code`;
    return found.map((r) => ({
      code: r.code,
      ownerType: r.owner_type,
      normalSide: r.normal_side,
      netDebit: BigInt(r.net_debit),
      debitBalances: BigInt(r.debit_balances),
      creditBalances: BigInt(r.credit_balances),
      ownersWithBalance: r.owners_with_balance,
    }));
  }
}

type Movements = Awaited<ReturnType<FinanceReportsService['movements']>>;
type IncomeSummary = Awaited<ReturnType<FinanceReportsService['incomeSummary']>>;
type FinancialPosition = Awaited<ReturnType<FinanceReportsService['financialPosition']>>;

async function* movementRows(report: Movements): AsyncGenerator<string> {
  const x = report.exponent;
  yield csvRow([
    'row_type',
    'account_code',
    'account_type',
    'normal_side',
    'kind',
    'reversal',
    'transaction_count',
    'opening_minor',
    'opening',
    'debit_minor',
    'debit',
    'credit_minor',
    'credit',
    'closing_minor',
    'closing',
    'currency',
  ]);
  for (const a of report.accounts) {
    const head = [a.code, a.type ?? '', a.normalSide];
    yield csvRow([
      'ACCOUNT',
      ...head,
      '',
      '',
      '',
      ...moneyCells(a.openingMinor, x),
      ...moneyCells(a.periodDebitMinor, x),
      ...moneyCells(a.periodCreditMinor, x),
      ...moneyCells(a.closingMinor, x),
      report.currency,
    ]);
    for (const k of a.kinds) {
      yield csvRow([
        'KIND',
        ...head,
        k.kind,
        String(k.reversal),
        String(k.transactionCount),
        '',
        '',
        ...moneyCells(k.debitMinor, x),
        ...moneyCells(k.creditMinor, x),
        '',
        '',
        report.currency,
      ]);
    }
  }
}

async function* incomeRows(report: IncomeSummary): AsyncGenerator<string> {
  const x = report.exponent;
  yield csvRow([
    'row_type',
    'account_code',
    'account_type',
    'kind',
    'reversal',
    'transaction_count',
    'debit_minor',
    'debit',
    'credit_minor',
    'credit',
    'net_minor',
    'net',
    'currency',
  ]);
  const total = (rowType: string, minor: string) =>
    csvRow([rowType, ...Array<string>(9).fill(''), ...moneyCells(minor, x), report.currency]);
  for (const line of report.lines) {
    yield csvRow([
      'LINE',
      line.code,
      line.type ?? '',
      ...Array<string>(7).fill(''),
      ...moneyCells(line.netMinor, x),
      report.currency,
    ]);
    for (const k of line.kinds) {
      yield csvRow([
        'KIND',
        line.code,
        line.type ?? '',
        k.kind,
        String(k.reversal),
        String(k.transactionCount),
        ...moneyCells(k.debitMinor, x),
        ...moneyCells(k.creditMinor, x),
        ...moneyCells(k.netMinor, x),
        report.currency,
      ]);
    }
  }
  for (const u of report.unclassified) {
    yield csvRow([
      'UNCLASSIFIED',
      u.code,
      '',
      '',
      '',
      '',
      ...moneyCells(u.periodDebitMinor, x),
      ...moneyCells(u.periodCreditMinor, x),
      '',
      '',
      report.currency,
    ]);
  }
  yield total('TOTAL_REVENUE', report.totalRevenueMinor);
  yield total('TOTAL_EXPENSE', report.totalExpenseMinor);
  yield total('OPERATING_RESULT', report.operatingResultMinor);
  yield total('OTHER_ACCOUNTS_NET_DEBIT', report.check.otherAccountsNetDebitMinor);
  yield csvRow(['BALANCED', String(report.check.balanced), ...Array<string>(11).fill('')]);
}

async function* positionCsvRows(report: FinancialPosition): AsyncGenerator<string> {
  const x = report.exponent;
  yield csvRow([
    'row_type',
    'account_code',
    'account_type',
    'balance_minor',
    'balance',
    'contra_minor',
    'contra',
    'owners_with_balance',
    'currency',
  ]);
  for (const a of report.accounts) {
    yield csvRow([
      'ACCOUNT',
      a.code,
      a.type ?? '',
      ...moneyCells(a.balanceMinor, x),
      ...moneyCells(a.contraMinor, x),
      String(a.ownersWithBalance),
      report.currency,
    ]);
  }
  for (const u of report.unclassified) {
    yield csvRow([
      'UNCLASSIFIED',
      u.code,
      '',
      ...moneyCells(u.netDebitMinor, x),
      '',
      '',
      '',
      report.currency,
    ]);
  }
  const total = (rowType: string, minor: string) =>
    csvRow([rowType, '', '', ...moneyCells(minor, x), '', '', '', report.currency]);
  yield total('TOTAL_ASSETS', report.totalAssetsMinor);
  yield total('TOTAL_LIABILITIES', report.totalLiabilitiesMinor);
  yield total('TOTAL_EQUITY', report.totalEquityMinor);
  yield total('CUMULATIVE_RESULT', report.cumulativeResultMinor);
  yield csvRow(['BALANCED', String(report.balanced), ...Array<string>(7).fill('')]);
}
