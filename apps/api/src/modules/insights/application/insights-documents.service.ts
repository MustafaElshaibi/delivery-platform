import { Injectable } from '@nestjs/common';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import type { Principal } from '../../identity/identity.public.js';
import { formatMinor } from '../../ledger/ledger.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  type DocumentColumn,
  type DocumentContent,
  type DocumentFact,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  type LineBudget,
  ReportPage,
} from '../../reporting/reporting.public.js';
import { closureReason, INSIGHTS_WORDS, type InsightsWord } from '../domain/report-words.js';
import { type InsightsFilter, InsightsService } from './insights.service.js';

type Sales = Awaited<ReturnType<InsightsService['salesOf']>>;
type Store = Sales['bestStores'][number];

const OUTCOMES = [
  'placed',
  'delivered',
  'open',
  'rejected',
  'unanswered',
  'cancelled',
  'notDelivered',
] as const;
const DELIVERY_TOTALS = [
  'deliveries',
  'delivered',
  'open',
  'failed',
  'cancelled',
  'escalated',
  'offers',
  'accepted',
] as const;
const PARTS = ['doorToDoor', 'search', 'storeWait', 'ride'] as const;

/** The Insights page as documents: the figures of the screen, from the same service. */
@Injectable()
export class InsightsDocuments {
  constructor(
    private readonly insights: InsightsService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly merchants: MerchantQueries,
  ) {}

  async build(
    report: 'insights-sales' | 'insights-delivery',
    principal: Principal,
    filter: InsightsFilter,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    return report === 'insights-sales'
      ? this.sales(filter, language, lines)
      : this.delivery(principal, filter, language, lines);
  }

  private async sales(filter: InsightsFilter, language: DocumentLanguage, lines: LineBudget) {
    const s = await this.insights.salesOf(filter);
    const page = await this.page('insights-sales', filter.marketId, language);
    const { say, column, row: line } = page;
    const money = (minor: string | null) =>
      minor === null ? null : formatMinor(BigInt(minor), s.currency.exponent);
    const both = (label: InsightsWord, now: string | null, before: string | null) =>
      line([say(label), now, before]);
    const beside = (kind: 'money' | 'count') => [
      column('figure', 'text'),
      column('thisPeriod', kind),
      column('periodBefore', kind),
    ];
    const customers = ['total', 'new', 'returning', 'repeat'] as const;
    const storeRows = (stores: Store[]) =>
      stores.map((x) =>
        line([
          page.name(x.storeName, x.storeNameAr),
          count(x.placed),
          count(x.delivered),
          count(x.lost),
          money(x.salesMinor),
        ]),
      );
    const storeColumns = [
      column('store', 'text'),
      column('placed', 'count'),
      column('delivered', 'count'),
      column('lost', 'count'),
      column('sales', 'money'),
    ];
    return page.document(
      [...page.days(s), ...(await this.part(page, filter))],
      [
        page.table(lines, 'money', beside('money'), [
          both('sales', money(s.current.salesMinor), money(s.previous.salesMinor)),
          both('average', money(s.current.averageOrderMinor), money(s.previous.averageOrderMinor)),
        ]),
        page.table(
          lines,
          'orders',
          beside('count'),
          OUTCOMES.map((o) => both(o, count(s.current[o]), count(s.previous[o]))),
        ),
        page.table(
          lines,
          'customers',
          beside('count'),
          customers.map((c) =>
            both(`customers_${c}`, count(s.customers.current[c]), count(s.customers.previous[c])),
          ),
        ),
        page.table(
          lines,
          'perDay',
          [
            column('day', 'day'),
            column('placed', 'count'),
            column('delivered', 'count'),
            column('sales', 'money'),
          ],
          s.byDay.map((d) =>
            line([d.date, count(d.placed), count(d.delivered), money(d.salesMinor)]),
          ),
        ),
        page.table(lines, 'bestStores', storeColumns, storeRows(s.bestStores)),
        page.table(lines, 'lostStores', storeColumns, storeRows(s.lostStores)),
        page.table(
          lines,
          'products',
          [
            column('product', 'text'),
            column('store', 'text'),
            column('sold', 'count'),
            column('sales', 'money'),
          ],
          s.products.map((p) =>
            line([
              page.name(p.name, p.nameAr),
              page.name(p.storeName, p.storeNameAr),
              count(p.quantity),
              money(p.salesMinor),
            ]),
          ),
        ),
        page.table(
          lines,
          'closures',
          [column('outcome', 'text'), column('reason', 'text'), column('orders', 'count')],
          s.closures.map((c) =>
            line([say(`status_${c.status}`), closureReason(c.reason, language), count(c.count)]),
          ),
        ),
      ],
    );
  }

  private async delivery(
    principal: Principal,
    filter: InsightsFilter,
    language: DocumentLanguage,
    lines: LineBudget,
  ) {
    const d = await this.insights.deliveryOf(principal, filter);
    const page = await this.page('insights-delivery', filter.marketId, language);
    const { say, column, row: line } = page;
    // Absent, not empty, for a caller who may not read reviews.
    const rated = d.couriers.some((c) => 'rating' in c);
    return page.document(
      [...page.days(d), ...(await this.part(page, filter))],
      [
        page.table(
          lines,
          'deliveries',
          [
            column('figure', 'text'),
            column('thisPeriod', 'count'),
            column('periodBefore', 'count'),
          ],
          DELIVERY_TOTALS.map((k) => line([say(k), count(d.current[k]), count(d.previous[k])])),
        ),
        page.table(
          lines,
          'times',
          [
            column('part', 'text'),
            column('half', 'count'),
            column('nineOfTen', 'count'),
            column('halfBefore', 'count'),
            column('measured', 'count'),
          ],
          PARTS.map((k) =>
            line([
              say(k),
              minutes(d.current[k].medianSeconds),
              minutes(d.current[k].p90Seconds),
              minutes(d.previous[k].medianSeconds),
              count(d.current[k].count),
            ]),
          ),
        ),
        page.table(
          lines,
          'couriers',
          [
            column('courier', 'text'),
            column('delivered', 'count'),
            column('failed', 'count'),
            column('offers', 'count'),
            column('accepted', 'count'),
            column('declined', 'count'),
            column('noAnswer', 'count'),
            column('rideHalf', 'count'),
            ...(rated ? [column('rating', 'text')] : []),
          ],
          d.couriers.map((c) =>
            line([
              c.displayName || c.courierId,
              count(c.delivered),
              count(c.failed),
              count(c.offers),
              count(c.accepted),
              count(c.declined),
              count(c.unanswered),
              minutes(c.rideMedianSeconds),
              ...(rated
                ? [c.rating ? page.ordered(`${c.rating.average} (${c.rating.count})`) : null]
                : []),
            ]),
          ),
          d.courierCount > d.couriers.length,
        ),
      ],
    );
  }

  /** Which city or branch, when the figures are not of the whole market. */
  private async part(page: Page, { cityId, storeId }: InsightsFilter): Promise<DocumentFact[]> {
    if (storeId) {
      const store = (await this.merchants.storeSummaries([storeId])).get(storeId);
      return [
        page.fact(page.say('branch'), page.name(store?.name ?? storeId, store?.nameAr ?? null)),
      ];
    }
    const city = cityId ? (await this.cities.list()).find((c) => c.id === cityId) : null;
    return city ? [page.fact(page.say('city'), page.name(city.nameEn, city.nameAr))] : [];
  }

  private async page(
    report: 'insights-sales' | 'insights-delivery',
    marketId: string,
    language: DocumentLanguage,
  ) {
    const market = await this.markets.get(marketId);
    const name = (await this.markets.names([marketId])).get(marketId);
    return new Page(report, language, {
      market: name ?? marketId,
      currency: market?.currencyCode ?? '',
    });
  }
}

const count = (n: number) => String(n);
/** Whole minutes, and never 0 for something that did happen. */
const minutes = (seconds: number | null) =>
  seconds === null ? null : String(Math.max(1, Math.round(seconds / 60)));

class Page extends ReportPage {
  readonly say = (word: InsightsWord): string => INSIGHTS_WORDS[word][this.language];
  readonly column = (key: InsightsWord, kind: DocumentColumn['kind']): DocumentColumn => ({
    key,
    label: this.say(key),
    kind,
  });
  readonly row = (cells: (string | null)[]): DocumentRow => ({ role: 'line', cells });

  name(name: string, nameAr: string | null): string {
    return (this.language === 'ar' && nameAr) || name;
  }

  /** The days, on the clock they follow. */
  days({ from, to, timezone }: { from: string; to: string; timezone: string }): DocumentFact[] {
    return [
      this.fact(this.say('period'), `${this.ordered(from)} ${this.say('to')} ${this.ordered(to)}`),
      this.fact(this.say('clock'), timezone, 'code'),
    ];
  }

  table(
    lines: LineBudget,
    title: InsightsWord,
    columns: DocumentColumn[],
    all: DocumentRow[],
    cut = false,
  ): DocumentTable {
    const { rows, more } = lines.take(all);
    return {
      title: this.say(title) + (cut ? ` (${this.say('firstFifty')})` : ''),
      columns,
      rows,
      empty: this.say('nothing'),
      more,
    };
  }
}
