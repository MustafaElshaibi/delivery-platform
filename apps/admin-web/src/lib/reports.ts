/**
 * Reports to look at, print and keep (T-SETTLEMENT-010): what each one is asked, and how its values are
 * shown. Nothing here adds up or converts: every figure is the API's text.
 */
import { z } from './zod';

export const REPORT_FORMATS = ['xlsx', 'docx', 'pdf'] as const;
export type ReportFormat = (typeof REPORT_FORMATS)[number];
export const REPORT_LANGUAGES = ['ar', 'en'] as const;
export type ReportLanguage = (typeof REPORT_LANGUAGES)[number];

/** Reports of a period, and reports at one moment, both answered by the ledger. */
export const LEDGER_PERIOD_REPORTS = [
  'account-statement',
  'merchant-statement',
  'courier-statement',
  'suspense',
  'general-ledger',
  'movements',
  'income-summary',
] as const;
export const LEDGER_MOMENT_REPORTS = [
  'custody',
  'receivables',
  'payables',
  'trial-balance',
  'financial-position',
] as const;

const id = z.uuid();
const instant = z.iso.datetime();
const OWNERS = ['MERCHANT', 'COURIER', 'CUSTOMER'] as const;

/** One report and what it covers. The API says what is missing or not allowed. */
export const reportQuestion = z.discriminatedUnion('report', [
  z.object({
    report: z.enum(LEDGER_PERIOD_REPORTS),
    marketId: id,
    from: instant,
    to: instant,
    code: z
      .string()
      .regex(/^[a-z_]{1,64}$/)
      .optional(),
    ownerType: z.enum(OWNERS).optional(),
    ownerId: id.optional(),
    partyId: id.optional(),
  }),
  z.object({
    report: z.enum(LEDGER_MOMENT_REPORTS),
    marketId: id,
    asOf: instant,
    ownerType: z.enum(OWNERS).optional(),
    ownerId: id.optional(),
    includeZero: z.stringbool().or(z.boolean()).optional(),
  }),
  z.object({ report: z.literal('payouts'), marketId: id, from: instant, to: instant }),
  z.object({ report: z.literal('in-flight'), marketId: id }),
  z.object({ report: z.literal('settlement-statement'), statementId: id }),
  z.object({ report: z.literal('cash-reconciliation'), marketId: id }),
  z.object({
    report: z.enum(['insights-sales', 'insights-delivery']),
    marketId: id,
    cityId: id.optional(),
    storeId: id.optional(),
    days: z.coerce.number().int().optional(),
    from: z.iso.date().optional(),
    to: z.iso.date().optional(),
  }),
]);
export type ReportQuestion = z.infer<typeof reportQuestion>;
export type ReportName = ReportQuestion['report'];

export const REPORT_FILE_PATH = '/api/reports/file';

/** The address of a report as a file; `inline` opens it in the browser, to print. */
export function reportFileHref(
  question: ReportQuestion,
  file: { format: ReportFormat; language: ReportLanguage; inline?: boolean },
): string {
  const params = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...question, ...file })) {
    if (value !== undefined && value !== false && value !== '') params.set(key, String(value));
  }
  return `${REPORT_FILE_PATH}?${params}`;
}

export type ValueKind = 'text' | 'code' | 'money' | 'count' | 'instant' | 'day';
export const isFigure = (kind: string) => kind === 'money' || kind === 'count';

/** "-1234567.50" → "-1,234,567.50"; an instant as "2026-12-26 20:19". As the files write them. */
export function reportValue(value: string | null, kind: string): string {
  if (value === null || value === '') return '';
  // A total writes its name in the first column, which may be one of dates.
  if (kind === 'instant' && /^\d{4}-/.test(value)) return value.slice(0, 16).replace('T', ' ');
  if (!isFigure(kind)) return value;
  const [whole = '', fraction] = value.replace('-', '').split('.');
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${value.startsWith('-') ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}
