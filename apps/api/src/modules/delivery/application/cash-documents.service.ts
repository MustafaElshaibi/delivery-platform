import { Injectable } from '@nestjs/common';
import { MarketQueries } from '../../geo/geo.public.js';
import { formatMinor } from '../../ledger/ledger.public.js';
import {
  type DocumentContent,
  type DocumentLanguage,
  type LineBudget,
  ReportPage,
} from '../../reporting/reporting.public.js';
import { CourierCashService } from './courier-cash.service.js';

const WORDS = {
  asOf: { ar: 'كما في (بالتوقيت العالمي)', en: 'As of (UTC)' },
  due: { ar: 'مهلة تسليم النقد (ساعة)', en: 'Cash is due within (hours)' },
  courier: { ar: 'المندوب', en: 'Courier' },
  collected: { ar: 'المحصَّل', en: 'Collected' },
  handedIn: { ar: 'المسلَّم', en: 'Handed in' },
  held: { ar: 'في اليد', en: 'In hand' },
  books: { ar: 'الدفاتر', en: 'Books' },
  difference: { ar: 'الفرق', en: 'Difference' },
  shortage: { ar: 'عجز لم يُسوَّ', en: 'Short, not settled' },
  oldest: { ar: 'أقدم نقد', en: 'Oldest cash' },
  state: { ar: 'الحالة', en: 'State' },
  overdue: { ar: 'متأخر', en: 'Overdue' },
  onTime: { ar: 'في الموعد', en: 'On time' },
  total: { ar: 'الإجمالي', en: 'Total' },
  empty: {
    ar: 'لم يتعامل أي مندوب بالنقد في هذا السوق بعد.',
    en: 'No courier has handled cash in this market yet.',
  },
} as const;

const AMOUNTS = [
  'collectedMinor',
  'handedInMinor',
  'heldMinor',
  'booksMinor',
  'differenceMinor',
  'openShortageMinor',
] as const;

/** The courier cash reconciliation as a document: the figures of the screen, and their totals. */
@Injectable()
export class CashDocuments {
  constructor(
    private readonly cash: CourierCashService,
    private readonly markets: MarketQueries,
  ) {}

  async reconciliation(
    marketId: string,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    const report = await this.cash.reconciliation(marketId);
    const market = await this.markets.get(marketId);
    const names = await this.markets.names([marketId]);
    const page = new ReportPage('cash-reconciliation', language, {
      market: names.get(marketId) ?? marketId,
      currency: report.currency,
    });
    const say = (key: keyof typeof WORDS) => WORDS[key][language];
    const money = (minor: string | bigint) =>
      formatMinor(BigInt(minor), market?.currencyExponent ?? 0);
    const column = (key: keyof typeof WORDS, kind: 'text' | 'money' | 'instant') => ({
      key,
      label: say(key),
      kind,
    });
    const { rows, more } = lines.take(report.rows);
    const table = rows.map((r) =>
      page.line([
        r.courierName || r.courierId,
        ...AMOUNTS.map((key) => money(r[key])),
        r.oldestHeldAt?.toISOString() ?? null,
        r.oldestHeldAt ? say(r.overdue ? 'overdue' : 'onTime') : null,
      ]),
    );
    if (report.rows.length > 0) {
      const sum = (key: (typeof AMOUNTS)[number]) =>
        report.rows.reduce((total, r) => total + BigInt(r[key]), 0n);
      table.push(
        page.line([say('total'), ...AMOUNTS.map((k) => money(sum(k))), null, null], 'total'),
      );
    }
    return page.document(
      [
        page.fact(say('asOf'), new Date().toISOString(), 'instant'),
        page.fact(say('due'), String(report.dueAfterHours), 'count'),
      ],
      [
        {
          title: null,
          columns: [
            column('courier', 'text'),
            column('collected', 'money'),
            column('handedIn', 'money'),
            column('held', 'money'),
            column('books', 'money'),
            column('difference', 'money'),
            column('shortage', 'money'),
            column('oldest', 'instant'),
            column('state', 'text'),
          ],
          rows: table,
          empty: say('empty'),
          more,
        },
      ],
    );
  }
}
