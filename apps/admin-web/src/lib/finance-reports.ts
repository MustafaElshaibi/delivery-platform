/**
 * Pure helpers of the finance overview and reports (T-SETTLEMENT-005). Days are UTC: the platform
 * holds no market time zone. Nothing here adds money up: every figure is the API's.
 */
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
] as const;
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
  ownerType: z.enum(['MERCHANT', 'COURIER', 'CUSTOMER']).optional().catch(undefined),
  ownerId: id,
  partyId: id,
});
export type LedgerReportSearch = z.infer<typeof ledgerReportSearch>;

/** The balances report that lists the owners of a party-owned account code. */
const BALANCE_REPORT: Record<string, 'custody' | 'receivables' | 'payables'> = {
  courier_cash_in_hand: 'custody',
  merchant_receivable: 'receivables',
  courier_receivable: 'receivables',
  merchant_payable: 'payables',
  courier_payable: 'payables',
  refunds_payable: 'payables',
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
  const ownerType = account.ownerType as 'MERCHANT' | 'COURIER' | 'CUSTOMER';
  return report ? { report, marketId, to, ownerType } : null;
}

export type FinanceCsvReport = 'movements' | 'income-summary' | 'financial-position' | 'payouts';

export function financeCsvHref(
  report: FinanceCsvReport,
  query: { marketId: string; from?: string; to?: string; asOf?: string },
): string {
  return `/api/finance-reports/csv?${new URLSearchParams({ report, ...query })}`;
}
