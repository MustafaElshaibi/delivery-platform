import type {
  DocumentColumn,
  DocumentContent,
  DocumentLanguage,
  DocumentRow,
  ReportName,
} from '../../../platform/documents/index.js';
import { REPORT_CATALOGUE, type Words } from './report-catalogue.js';

const WORDS = {
  market: { ar: 'السوق', en: 'Market' },
  marketName: { ar: 'سوق تجريبي', en: 'Sample market' },
  period: { ar: 'الفترة', en: 'Period' },
  item: { ar: 'البند', en: 'Item' },
  debit: { ar: 'مدين', en: 'Debit' },
  credit: { ar: 'دائن', en: 'Credit' },
  balance: { ar: 'الرصيد', en: 'Balance' },
  detail: { ar: 'تفصيل', en: 'Detail' },
  total: { ar: 'الإجمالي', en: 'Total' },
  empty: { ar: 'لا شيء', en: 'Nothing' },
  warning: {
    ar: 'أرقام تجريبية لعرض التصميم فقط.',
    en: 'Made-up figures, only to show the design.',
  },
} satisfies Record<string, Words>;

const LINES: readonly Words[] = [
  { ar: 'مستحقات التجار', en: 'Merchant payable' },
  { ar: 'نقد لدى المندوبين', en: 'Courier cash in hand' },
  { ar: 'إيراد العمولة', en: 'Commission revenue' },
  { ar: 'إيراد رسوم التوصيل', en: 'Delivery fee revenue' },
];
const AMOUNTS = [
  ['0.00', '1250000.00', '1250000.00'],
  ['980500.00', '0.00', '980500.00'],
  ['0.00', '150000.50', '150000.50'],
  ['0.00', '84000.00', '84000.00'],
] as const;

/** Made-up lines with every column and kind of line a report has, for the design page. */
export function sampleContent(report: ReportName, language: DocumentLanguage): DocumentContent {
  const say = (key: keyof typeof WORDS) => WORDS[key][language];
  const entry = REPORT_CATALOGUE[report];
  const optional: DocumentColumn[] = entry.optional.map((c) => ({
    key: c.key,
    label: c.label[language],
    kind: 'code',
    optional: true,
  }));
  const figure = (key: 'debit' | 'credit' | 'balance'): DocumentColumn => ({
    key,
    label: say(key),
    kind: 'money',
  });
  const row = (role: DocumentRow['role'], name: string, figures: readonly (string | null)[]) => ({
    role,
    cells: [
      name,
      ...optional.map((_, i) => (role === 'line' ? `SAMPLE-${i + 1}` : null)),
      ...figures,
    ],
  });
  return {
    language,
    title: entry.title[language],
    note: null,
    facts: [
      { label: say('market'), value: say('marketName'), kind: 'text' },
      { label: say('period'), value: '2026-12-01 / 2026-12-31', kind: 'code' },
    ],
    warnings: [say('warning')],
    tables: [
      {
        title: null,
        columns: [
          { key: 'item', label: say('item'), kind: 'text' },
          ...optional,
          figure('debit'),
          figure('credit'),
          figure('balance'),
        ],
        rows: [
          ...LINES.flatMap((name, i) => {
            const [debit, credit, balance] = AMOUNTS[i]!;
            const detail = row('detail', say('detail'), [debit, credit, null]);
            return [
              row('line', name[language], [debit, credit, balance]),
              ...(entry.details ? [detail] : []),
            ];
          }),
          row('total', say('total'), ['980500.00', '1484000.50', null]),
        ],
        empty: say('empty'),
      },
    ],
  };
}
