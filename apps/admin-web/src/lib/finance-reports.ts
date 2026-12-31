/**
 * Pure helpers of the finance overview and reports (T-SETTLEMENT-005). Days are UTC: the platform
 * holds no market time zone. Nothing here adds money up: every figure is the API's.
 */
import type { ReportQuestion } from './reports';
import { z } from './zod';

export const todayUtc = (now: Date = new Date()) => now.toISOString().slice(0, 10);
export const monthStart = (day: string) => `${day.slice(0, 7)}-01`;
export const dayStart = (day: string) => `${day}T00:00:00.000Z`;
export const dayEnd = (day: string) => `${day}T23:59:59.999Z`;

export const ACCOUNT_GROUPS = {
  cash: ['platform_cash', 'bank_clearing', 'payment_provider_clearing'],
  owedByPlatform: [
    'merchant_payable',
    'courier_payable',
    'refunds_payable',
    'customer_prepayments',
  ],
  owedToPlatform: ['merchant_receivable', 'courier_receivable', 'courier_cash_in_hand'],
  suspense: [
    'cash_collection_suspense',
    'cash_remittance_suspense',
    'cash_overpayment_suspense',
    'unapplied_provider_receipts',
  ],
} as const;
export type AccountGroup = keyof typeof ACCOUNT_GROUPS | 'other';

/** The accounts of each overview card, in the card's order. No account is ever left out. */
export function groupAccounts<T extends { code: string }>(
  accounts: readonly T[],
): Record<AccountGroup, T[]> {
  const known = Object.values(ACCOUNT_GROUPS).flat() as string[];
  const pick = (codes: readonly string[]) =>
    codes.flatMap((code) => accounts.filter((a) => a.code === code));
  return {
    cash: pick(ACCOUNT_GROUPS.cash),
    owedByPlatform: pick(ACCOUNT_GROUPS.owedByPlatform),
    owedToPlatform: pick(ACCOUNT_GROUPS.owedToPlatform),
    suspense: pick(ACCOUNT_GROUPS.suspense),
    other: accounts.filter((a) => !known.includes(a.code)),
  };
}

const LEDGER_REPORTS = [
  'account',
  'merchant',
  'courier',
  'custody',
  'receivables',
  'payables',
  'suspense',
  'trial',
  'general',
] as const;
export type LedgerReport = (typeof LEDGER_REPORTS)[number];
const day = z.iso.date().optional().catch(undefined);
const id = z.uuid().optional().catch(undefined);

/** URL parameters of `/ledger-reports`; an invalid value is dropped, never sent on. */
export const ledgerReportSearch = z.object({
  report: z.enum(LEDGER_REPORTS).optional().catch(undefined),
  marketId: id,
  from: day,
  to: day,
  code: z
    .string()
    .regex(/^[a-z_]{1,64}$/)
    .optional()
    .catch(undefined),
  ownerType: z.enum(['MERCHANT', 'COURIER', 'CUSTOMER', 'EMPLOYEE']).optional().catch(undefined),
  ownerId: id,
  partyId: id,
  zero: z.boolean().optional().catch(undefined),
});
export type LedgerReportSearch = z.infer<typeof ledgerReportSearch>;

const PERIOD = {
  account: 'account-statement',
  merchant: 'merchant-statement',
  courier: 'courier-statement',
  suspense: 'suspense',
  general: 'general-ledger',
} as const;
const MOMENT = {
  custody: 'custody',
  receivables: 'receivables',
  payables: 'payables',
  trial: 'trial-balance',
} as const;
/** Whether a report shows a moment (one day) instead of a period. */
export const atMoment = (report: LedgerReport): report is keyof typeof MOMENT => report in MOMENT;

/** What the page has chosen, as a question to ask; null while something is still to choose. */
export function ledgerQuestion(
  chosen: LedgerReportSearch & { report: LedgerReport; from: string; to: string },
  accountOwner: 'PLATFORM' | 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE' | undefined,
): ReportQuestion | null {
  const { report, marketId, code, ownerType, ownerId, partyId } = chosen;
  if (!marketId) return null;
  if (atMoment(report)) {
    const balances = report !== 'trial';
    return {
      report: MOMENT[report],
      marketId,
      asOf: dayEnd(chosen.to),
      ...(balances && ownerType ? { ownerType, ...(ownerId ? { ownerId } : {}) } : {}),
      ...(balances && chosen.zero ? { includeZero: true } : {}),
    };
  }
  const period = {
    report: PERIOD[report],
    marketId,
    from: dayStart(chosen.from),
    to: dayEnd(chosen.to),
  };
  if (report === 'merchant' || report === 'courier') {
    return partyId ? { ...period, partyId } : null;
  }
  if (report !== 'account') return period;
  if (!code || !accountOwner) return null;
  if (accountOwner === 'PLATFORM') return { ...period, code };
  return ownerId ? { ...period, code, ownerType: accountOwner, ownerId } : null;
}

/** The same question for the CSV download, or null where there is none. */
export function ledgerCsvHref(
  report: LedgerReport,
  question: ReportQuestion,
  currency: string | undefined,
): string | undefined {
  if (report === 'trial') return undefined;
  const { report: _, ...asked } = question;
  const params = new URLSearchParams(
    Object.entries(asked).flatMap(([k, v]) => (v === undefined ? [] : [[k, String(v)]])),
  );
  if (report !== 'general') return `/api/ledger-reports/csv?report=${report}&${params}`;
  if (!currency || !('to' in question) || !question.to) return undefined;
  // This download ends before `to`; the page's last day is included.
  params.set('to', new Date(Date.parse(question.to) + 1).toISOString());
  return `/api/accounting/csv?${params}&currency=${currency}`;
}

/** The balances report that lists the owners of a party-owned account code. */
const BALANCE_REPORT: Record<string, 'custody' | 'receivables' | 'payables'> = {
  courier_cash_in_hand: 'custody',
  merchant_receivable: 'receivables',
  courier_receivable: 'receivables',
  merchant_payable: 'payables',
  courier_payable: 'payables',
  refunds_payable: 'payables',
  courier_extra_cash_held: 'payables',
  employee_receivable: 'receivables',
};

/**
 * Where an amount is explained: the account statement of a platform account, or the balances by
 * owner (as of the period end) for a party-owned code. Null when no report can show it.
 */
export function drillDown(
  account: { code: string; ownerType: string },
  period: { marketId: string; from: string; to: string },
): LedgerReportSearch | null {
  const { marketId, from, to } = period;
  if (account.ownerType === 'PLATFORM') {
    return { report: 'account', marketId, from, to, code: account.code };
  }
  const report = BALANCE_REPORT[account.code];
  const ownerType = account.ownerType as 'MERCHANT' | 'COURIER' | 'CUSTOMER' | 'EMPLOYEE';
  return report ? { report, marketId, to, ownerType } : null;
}

export type FinanceCsvReport = 'movements' | 'income-summary' | 'financial-position' | 'payouts';

export function financeCsvHref(
  report: FinanceCsvReport,
  query: { marketId: string; from?: string; to?: string; asOf?: string },
): string {
  return `/api/finance-reports/csv?${new URLSearchParams({ report, ...query })}`;
}
