import { Injectable } from '@nestjs/common';
import { CityQueries, MarketQueries } from '../../geo/geo.public.js';
import type { Principal } from '../../identity/identity.public.js';
import { formatMinor } from '../../ledger/ledger.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import {
  type DocumentColumn,
  type DocumentContent,
  type DocumentLanguage,
  type DocumentRow,
  type DocumentTable,
  type LineBudget,
  ReportPage,
} from '../../reporting/reporting.public.js';
import { INSIGHTS_WORDS, reasonName, STATUS_WORDS } from '../domain/insights-words.js';
import { type InsightsFilter, InsightsService } from './insights.service.js';

type Word = keyof typeof INSIGHTS_WORDS;
type Sales = Awaited<ReturnType<InsightsService['salesOf']>>;
type Delivery = Awaited<ReturnType<InsightsService['deliveryOf']>>;
type Cell = string | number | null;

/** The insights as a document: the figures of the two JSON answers, nothing worked out here. */
@Injectable()
export class InsightsDocuments {
  constructor(
    private readonly insights: InsightsService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly merchants: MerchantQueries,
  ) {}

  async build(
    principal: Principal,
    filter: InsightsFilter,
    language: DocumentLanguage,
    lines: LineBudget,
  ): Promise<DocumentContent> {
    const sales = await this.insights.salesOf(filter);
    const delivery = await this.insights.deliveryOf(principal, filter);
    const markets = await this.markets.names([sales.marketId]);
    const page = new Page(language, lines, {
      market: markets.get(sales.marketId) ?? sales.marketId,
      currency: sales.currency.code,
    });
    const { say } = page;
    const facts = [
      page.between(say('period'), page.ordered(sales.from), page.ordered(sales.to)),
      page.fact(say('clock'), sales.timezone, 'code'),
    ];
    if (filter.cityId) {
      const city = (await this.cities.list()).find((c) => c.id === filter.cityId);
      if (city) facts.push(page.fact(say('city'), language === 'ar' ? city.nameAr : city.nameEn));
    }
    if (filter.storeId) {
      const store = (await this.merchants.storeSummaries([filter.storeId])).get(filter.storeId);
      if (store) facts.push(page.fact(say('store'), page.named(store.name, store.nameAr)));
    }
    return page.document(
      facts,
      [...salesTables(page, sales), ...deliveryTables(page, delivery), ...trendTables(page, sales)],
      [say('note')],
    );
  }
}

function salesTables(page: Page, s: Sales): DocumentTable[] {
  const { say, named } = page;
  const money = (minor: string | null) =>
    minor === null ? null : formatMinor(BigInt(minor), s.currency.exponent);
  const beside = (kind: 'money' | 'count') => [
    page.column('item', 'text'),
    page.column('period', kind),
    page.column('before', kind),
  ];
  const { current: now, previous: before, customers } = s;
  return [
    page.table('salesTable', beside('money'), [
      [say('sales'), money(now.salesMinor), money(before.salesMinor)],
      [say('average'), money(now.averageOrderMinor), money(before.averageOrderMinor)],
      [say('ownOffers'), money(now.ownOffersMinor), money(before.ownOffersMinor)],
    ]),
    page.table(
      'ordersTable',
      beside('count'),
      (
        [
          'placed',
          'delivered',
          'open',
          'rejected',
          'unanswered',
          'cancelled',
          'notDelivered',
        ] as const
      ).map((key) => [say(key), now[key], before[key]]),
    ),
    page.table('customersTable', beside('count'), [
      [say('customers'), customers.current.total, customers.previous.total],
      [say('newCustomers'), customers.current.new, customers.previous.new],
      [say('returning'), customers.current.returning, customers.previous.returning],
      [say('repeat'), customers.current.repeat, customers.previous.repeat],
    ]),
    page.table(
      'closuresTable',
      [
        page.column('outcome', 'text'),
        page.column('reason', 'text'),
        page.column('count', 'count'),
      ],
      s.closures.map((c) => [
        say(STATUS_WORDS[c.status] ?? 'cancelled'),
        reasonName(c.reason, page.language),
        c.count,
      ]),
    ),
    page.table(
      'bestStores',
      [
        page.column('store', 'text'),
        page.column('placed', 'count'),
        page.column('delivered', 'count'),
        page.column('sales', 'money'),
      ],
      s.bestStores.map((r) => [
        named(r.storeName, r.storeNameAr),
        r.placed,
        r.delivered,
        money(r.salesMinor),
      ]),
    ),
    page.table(
      'lostStores',
      [page.column('store', 'text'), page.column('placed', 'count'), page.column('lost', 'count')],
      s.lostStores.map((r) => [named(r.storeName, r.storeNameAr), r.placed, r.lost]),
    ),
    page.table(
      'products',
      [
        page.column('product', 'text'),
        page.column('store', 'text'),
        page.column('sold', 'count'),
        page.column('sales', 'money'),
      ],
      s.products.map((p) => [
        named(p.name, p.nameAr),
        named(p.storeName, p.storeNameAr),
        p.quantity,
        money(p.salesMinor),
      ]),
    ),
  ];
}

function deliveryTables(page: Page, d: Delivery): DocumentTable[] {
  const { say } = page;
  const { current: now, previous: before } = d;
  const rated = d.couriers.some((c) => 'rating' in c);
  const couriers = page.table(
    'couriers',
    [
      page.column('courier', 'text'),
      page.column('delivered', 'count'),
      page.column('failed', 'count'),
      page.column('offered', 'count'),
      page.column('took', 'count'),
      page.column('declined', 'count'),
      page.column('ignored', 'count'),
      page.column('rideTime', 'count'),
      ...(rated ? [page.optional('rating', 'code')] : []),
    ],
    d.couriers.map((c) => [
      c.displayName,
      c.delivered,
      c.failed,
      c.offers,
      c.accepted,
      c.declined,
      c.unanswered,
      minutes(c.rideMedianSeconds),
      ...(rated ? [c.rating ? `${c.rating.average.toFixed(1)} (${c.rating.count})` : null] : []),
    ]),
  );
  return [
    page.table(
      'timesTable',
      [
        page.column('step', 'text'),
        page.column('measured', 'count'),
        page.column('median', 'count'),
        page.column('p90', 'count'),
        page.column('medianBefore', 'count'),
      ],
      (['doorToDoor', 'search', 'storeWait', 'ride'] as const).map((key) => [
        say(key),
        now[key].count,
        minutes(now[key].medianSeconds),
        minutes(now[key].p90Seconds),
        minutes(before[key].medianSeconds),
      ]),
    ),
    page.table(
      'deliveriesTable',
      [page.column('item', 'text'), page.column('period', 'count'), page.column('before', 'count')],
      (
        [
          'deliveries',
          'delivered',
          'open',
          'failed',
          'cancelled',
          'escalated',
          'offers',
          'accepted',
        ] as const
      ).map((key) => [say(key), now[key], before[key]]),
    ),
    {
      ...couriers,
      // The answer names the fifty with most deliveries.
      title:
        d.courierCount > d.couriers.length
          ? `${say('couriers')} (${page.ordered(`${d.couriers.length} / ${d.courierCount}`)})`
          : say('couriers'),
    },
  ];
}

/** Day by day and hour by hour, last because they are long. */
function trendTables(page: Page, s: Sales): DocumentTable[] {
  const money = (minor: string) => formatMinor(BigInt(minor), s.currency.exponent);
  const days = page.table(
    'days',
    [
      page.column('day', 'day'),
      page.column('orders', 'count'),
      page.column('delivered', 'count'),
      page.column('sales', 'money'),
    ],
    s.byDay.map((d) => [d.date, d.placed, d.delivered, money(d.salesMinor)]),
  );
  const clock = (hour: number) => `${String(hour).padStart(2, '0')}:00`;
  return [
    {
      ...days,
      rows: [
        ...days.rows,
        page.line(
          [
            page.say('total'),
            String(s.current.placed),
            String(s.current.delivered),
            money(s.current.salesMinor),
          ],
          'total',
        ),
      ],
    },
    page.table(
      'hours',
      [page.column('hour', 'code'), page.column('orders', 'count')],
      s.byHour.map((h) => [clock(h.hour), h.placed]),
    ),
  ];
}

/** Whole minutes as the console shows them: never 0 for something that did happen. */
const minutes = (seconds: number | null) =>
  seconds === null ? null : Math.max(1, Math.round(seconds / 60));

class Page extends ReportPage {
  constructor(
    language: DocumentLanguage,
    private readonly lines: LineBudget,
    scope: { market: string; currency: string },
  ) {
    super('insights', language, scope);
  }

  readonly say = (key: Word): string => INSIGHTS_WORDS[key][this.language];
  readonly named = (name: string, nameAr: string | null): string =>
    (this.language === 'ar' && nameAr) || name;

  column(key: Word, kind: DocumentColumn['kind']): DocumentColumn {
    return { key, label: this.say(key), kind };
  }

  table(title: Word, columns: DocumentColumn[], cells: readonly Cell[][]): DocumentTable {
    const { rows, more } = this.lines.take(cells);
    return {
      title: this.say(title),
      columns,
      rows: rows.map((row): DocumentRow =>
        this.line(row.map((c) => (typeof c === 'number' ? String(c) : c))),
      ),
      empty: this.say('none'),
      more,
    };
  }
}
