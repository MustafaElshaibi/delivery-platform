/**
 * Pure shaping of the finance reports (T-SETTLEMENT-005): movements, income summary and financial
 * position, from grouped ledger sums. Framework-free; every amount is a bigint of minor units.
 *
 * A code that is not in the chart has no type. It is never dropped: the income summary and the
 * financial position list it in `unclassified` and are then not balanced.
 */
import { type AccountType, catalogueAccount } from './account-catalogue.js';
import { normalBalance } from './ledger-report-params.js';

/** One (account code, transaction kind, reversal) group, summed over every owner of the code. */
export interface KindRow {
  code: string;
  ownerType: string;
  normalSide: string;
  /** For a reversal: the kind of the posting it reverses. */
  kind: string;
  reversal: boolean;
  openDebit: bigint;
  openCredit: bigint;
  periodDebit: bigint;
  periodCredit: bigint;
  /** Transactions with an entry on the code inside the period. */
  transactionCount: number;
}

/** One account code at an instant; an "owner" is one ledger account of the code. */
export interface PositionRow {
  code: string;
  ownerType: string;
  normalSide: string;
  /** Debit minus credit over all owners. */
  netDebit: bigint;
  /** Σ (debit − credit) of the owners that are net debit. */
  debitBalances: bigint;
  /** Σ (credit − debit) of the owners that are net credit. */
  creditBalances: bigint;
  ownersWithBalance: number;
}

export interface AccountInfo {
  code: string;
  type: AccountType | null;
  ownerType: string;
  normalSide: string;
  nameEn: string;
  nameAr: string;
}

export function accountInfo(row: {
  code: string;
  ownerType: string;
  normalSide: string;
}): AccountInfo {
  const def = catalogueAccount(row.code);
  return {
    code: row.code,
    type: def?.type ?? null,
    ownerType: def?.owner ?? row.ownerType,
    normalSide: def?.normalSide ?? row.normalSide,
    nameEn: def?.nameEn ?? row.code,
    nameAr: def?.nameAr ?? row.code,
  };
}

function byCode<T extends { code: string }>(rows: readonly T[]): T[][] {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const group = groups.get(row.code);
    if (group) group.push(row);
    else groups.set(row.code, [row]);
  }
  return [...groups.values()];
}

const total = <T>(rows: readonly T[], of: (row: T) => bigint): bigint =>
  rows.reduce((sum, row) => sum + of(row), 0n);

const active = (rows: readonly KindRow[]) => rows.filter((r) => r.transactionCount > 0);

/** Opening, period debit and credit, and closing per code, signed on the normal side. */
export function shapeMovements(rows: readonly KindRow[]) {
  return byCode(rows).map((group) => {
    const info = accountInfo(group[0]!);
    const openDebit = total(group, (r) => r.openDebit);
    const openCredit = total(group, (r) => r.openCredit);
    const periodDebit = total(group, (r) => r.periodDebit);
    const periodCredit = total(group, (r) => r.periodCredit);
    return {
      ...info,
      openingMinor: normalBalance(info.normalSide, openDebit, openCredit).toString(),
      periodDebitMinor: periodDebit.toString(),
      periodCreditMinor: periodCredit.toString(),
      closingMinor: normalBalance(
        info.normalSide,
        openDebit + periodDebit,
        openCredit + periodCredit,
      ).toString(),
      kinds: active(group).map((r) => ({
        kind: r.kind,
        reversal: r.reversal,
        debitMinor: r.periodDebit.toString(),
        creditMinor: r.periodCredit.toString(),
        transactionCount: r.transactionCount,
      })),
    };
  });
}

/**
 * Revenue and expense of the period. By double entry the net debit of every other account over the
 * same period equals revenue − expense; `check` says whether it does.
 */
export function shapeIncomeSummary(rows: readonly KindRow[]) {
  const lines = [];
  const unclassified = [];
  let totalRevenue = 0n;
  let totalExpense = 0n;
  let otherNetDebit = 0n;
  for (const group of byCode(rows)) {
    const info = accountInfo(group[0]!);
    const periodDebit = total(group, (r) => r.periodDebit);
    const periodCredit = total(group, (r) => r.periodCredit);
    if (info.type === 'REVENUE') totalRevenue += periodCredit - periodDebit;
    else if (info.type === 'EXPENSE') totalExpense += periodDebit - periodCredit;
    else {
      otherNetDebit += periodDebit - periodCredit;
      if (info.type === null) {
        unclassified.push({
          code: info.code,
          periodDebitMinor: periodDebit.toString(),
          periodCreditMinor: periodCredit.toString(),
        });
      }
      continue;
    }
    const kinds = active(group);
    if (kinds.length === 0) continue;
    lines.push({
      ...info,
      netMinor: normalBalance(info.normalSide, periodDebit, periodCredit).toString(),
      kinds: kinds.map((r) => ({
        kind: r.kind,
        reversal: r.reversal,
        debitMinor: r.periodDebit.toString(),
        creditMinor: r.periodCredit.toString(),
        netMinor: normalBalance(info.normalSide, r.periodDebit, r.periodCredit).toString(),
        transactionCount: r.transactionCount,
      })),
    });
  }
  const operatingResult = totalRevenue - totalExpense;
  return {
    lines,
    totalRevenueMinor: totalRevenue.toString(),
    totalExpenseMinor: totalExpense.toString(),
    operatingResultMinor: operatingResult.toString(),
    check: {
      otherAccountsNetDebitMinor: otherNetDebit.toString(),
      balanced: unclassified.length === 0 && otherNetDebit === operatingResult,
    },
    unclassified,
  };
}

/** Assets, liabilities and equity at an instant; assets − liabilities − equity = result to date. */
export function shapeFinancialPosition(rows: readonly PositionRow[]) {
  const accounts = [];
  const unclassified = [];
  let assets = 0n;
  let liabilities = 0n;
  let equity = 0n;
  let result = 0n;
  for (const row of rows) {
    const info = accountInfo(row);
    if (info.type === null) {
      unclassified.push({ code: info.code, netDebitMinor: row.netDebit.toString() });
      continue;
    }
    if (info.type === 'REVENUE' || info.type === 'EXPENSE') {
      // A credit balance adds to the result, a debit balance takes from it.
      result -= row.netDebit;
      continue;
    }
    if (info.type === 'ASSET') assets += row.netDebit;
    else if (info.type === 'LIABILITY') liabilities -= row.netDebit;
    else equity -= row.netDebit;
    const debitNormal = info.normalSide === 'DEBIT';
    accounts.push({
      ...info,
      balanceMinor: (debitNormal ? row.netDebit : -row.netDebit).toString(),
      contraMinor: (debitNormal ? row.creditBalances : row.debitBalances).toString(),
      ownersWithBalance: row.ownersWithBalance,
    });
  }
  return {
    accounts,
    totalAssetsMinor: assets.toString(),
    totalLiabilitiesMinor: liabilities.toString(),
    totalEquityMinor: equity.toString(),
    cumulativeResultMinor: result.toString(),
    balanced: unclassified.length === 0 && assets - liabilities - equity === result,
    unclassified,
  };
}
