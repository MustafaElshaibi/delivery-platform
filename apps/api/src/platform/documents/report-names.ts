/** Every report staff can preview and download (T-SETTLEMENT-010). The design is chosen per report. */
export const REPORT_NAMES = [
  'account-statement',
  'merchant-statement',
  'courier-statement',
  'custody',
  'receivables',
  'payables',
  'suspense',
  'trial-balance',
  'general-ledger',
  'movements',
  'income-summary',
  'financial-position',
  'payouts',
  'in-flight',
  'settlement-statement',
  'cash-reconciliation',
  'insights-sales',
  'insights-delivery',
] as const;
export type ReportName = (typeof REPORT_NAMES)[number];
