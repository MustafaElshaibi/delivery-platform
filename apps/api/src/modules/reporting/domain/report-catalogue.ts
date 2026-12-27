import type { DocumentLanguage, ReportName } from '../../../platform/documents/index.js';

export type Words = Readonly<Record<DocumentLanguage, string>>;

/**
 * Columns a design may leave out: they explain a line and carry no figure. `shown` is what a
 * report does until someone decides otherwise.
 */
export interface OptionalColumn {
  key: string;
  label: Words;
  shown: boolean;
}

export interface ReportEntry {
  title: Words;
  optional: readonly OptionalColumn[];
  /** Has lines that explain the line above them (a movement by kind). */
  details: boolean;
  /** Wide enough to want the page on its side. */
  wide: boolean;
}

const words = (ar: string, en: string): Words => ({ ar, en });

const DESCRIPTION: OptionalColumn = {
  key: 'description',
  label: words('الوصف', 'Description'),
  shown: true,
};
const SOURCE: OptionalColumn = { key: 'source', label: words('المصدر', 'Source'), shown: false };
const TRANSACTION: OptionalColumn = {
  key: 'transaction',
  label: words('رقم المعاملة', 'Transaction ID'),
  shown: false,
};
const CODE: OptionalColumn = {
  key: 'code',
  label: words('رمز الحساب', 'Account code'),
  shown: false,
};
const TRANSACTIONS: OptionalColumn = {
  key: 'transactions',
  label: words('المعاملات', 'Transactions'),
  shown: true,
};
const OWNERS: OptionalColumn = {
  key: 'owners',
  label: words('عدد الأطراف', 'Parties'),
  shown: true,
};
const RECORD: OptionalColumn = { key: 'record', label: words('السجل', 'Record'), shown: true };

const RATING: OptionalColumn = {
  key: 'rating',
  label: words('تقييم المندوب', 'Courier rating'),
  shown: true,
};

const entry = (
  title: Words,
  optional: readonly OptionalColumn[] = [],
  flags: { details?: boolean; wide?: boolean } = {},
): ReportEntry => ({
  title,
  optional,
  details: flags.details ?? false,
  wide: flags.wide ?? false,
});

export const REPORT_CATALOGUE: Readonly<Record<ReportName, ReportEntry>> = {
  'account-statement': entry(words('كشف حساب', 'Account statement'), [
    DESCRIPTION,
    SOURCE,
    TRANSACTION,
  ]),
  'merchant-statement': entry(words('كشف حساب التاجر', 'Merchant statement'), [CODE]),
  'courier-statement': entry(words('كشف حساب المندوب', 'Courier statement'), [CODE]),
  custody: entry(words('النقد لدى المندوبين', 'Cash held by couriers'), [CODE]),
  receivables: entry(words('الذمم المدينة', 'Receivables'), [CODE]),
  payables: entry(words('الذمم الدائنة', 'Payables'), [CODE]),
  suspense: entry(words('الحسابات المعلقة وفروقات النقد', 'Suspense and cash differences'), [
    DESCRIPTION,
    SOURCE,
    TRANSACTION,
  ]),
  'trial-balance': entry(words('ميزان المراجعة', 'Trial balance'), [CODE]),
  'general-ledger': entry(
    words('دفتر الأستاذ العام', 'General ledger'),
    [DESCRIPTION, SOURCE, TRANSACTION],
    { wide: true },
  ),
  movements: entry(words('حركة الحسابات', 'Account movements'), [TRANSACTIONS], { details: true }),
  'income-summary': entry(words('ملخص الدخل', 'Income summary'), [TRANSACTIONS], { details: true }),
  'financial-position': entry(words('المركز المالي', 'Financial position'), [OWNERS]),
  payouts: entry(words('الصرف والرسوم والتحصيلات', 'Payouts, fees and collections'), [
    RECORD,
    TRANSACTION,
  ]),
  'in-flight': entry(words('مبالغ لم تكتمل بعد', 'Money still on its way')),
  'settlement-statement': entry(words('كشف تسوية', 'Settlement statement'), [SOURCE]),
  'cash-reconciliation': entry(words('مطابقة نقد المندوبين', 'Courier cash reconciliation'), [], {
    wide: true,
  }),
  insights: entry(words('مؤشرات الأعمال', 'Business insights'), [RATING], { wide: true }),
};

/** The label of an optional column, as its report prints it. */
export function optionalColumn(report: ReportName, key: string, language: DocumentLanguage) {
  const column = REPORT_CATALOGUE[report].optional.find((c) => c.key === key);
  if (!column) throw new Error(`${report} has no optional column ${key}`);
  return { key, label: column.label[language], optional: true as const };
}

/** The columns a report leaves out: what its design says, else what the catalogue does. */
export function hiddenColumns(report: ReportName, chosen: readonly string[] | undefined): string[] {
  const { optional } = REPORT_CATALOGUE[report];
  if (chosen) return optional.map((c) => c.key).filter((key) => chosen.includes(key));
  return optional.filter((c) => !c.shown).map((c) => c.key);
}
