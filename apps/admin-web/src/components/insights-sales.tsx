import type { ReactNode } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { amount, count, share } from '../lib/figures';
import { formatMinor } from '../lib/money';
import type { InsightsSales } from '../server/insights.functions';
import { ColumnChart } from './column-chart';
import { AsTable, Figure, Lines, Table } from './insights-parts';
import { Card, Empty } from './ui';

type Props = { sales: InsightsSales };
/** Narrows the page to one store. */
type Pick = { onStore: (storeId: string) => void };

/** What a market sold, by whom and to whom (T-WEB-020). */
export function SalesInsights({ sales, onStore }: Props & Pick) {
  return (
    <>
      <Figures sales={sales} />
      {sales.days > 1 && <PerDay sales={sales} />}
      <div className="grid items-start gap-6 lg:grid-cols-2">
        <div className="space-y-6">
          <BestStores sales={sales} onStore={onStore} />
          <LostStores sales={sales} onStore={onStore} />
          <Customers sales={sales} />
        </div>
        <div className="space-y-6">
          <Hours sales={sales} />
          <Outcomes sales={sales} />
        </div>
      </div>
      <Products sales={sales} />
    </>
  );
}

function Figures({ sales: s }: Props) {
  const t = useT().insights;
  const { current: now, previous: before, customers } = s;
  const lost = (x: InsightsSales['current']) => x.rejected + x.unanswered;
  const counted = (
    id: 'delivered' | 'lost' | 'customers' | 'newCustomers',
    a: number,
    b: number,
  ) => ({
    id,
    label: t.figures[id],
    value: count(a),
    before: count(b),
    moved: [BigInt(a), BigInt(b)] as const,
  });
  const average = [now.averageOrderMinor, before.averageOrderMinor] as const;
  return (
    <Card data-testid="insights-figures">
      <p className="mb-4 ws-body-sm ws-muted">{t.compared(s.days)}</p>
      <dl className="grid gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-3">
        <Figure
          id="sales"
          label={t.figures.sales}
          value={amount(now.salesMinor, s.currency)}
          before={amount(before.salesMinor, s.currency)}
          moved={[BigInt(now.salesMinor), BigInt(before.salesMinor)]}
          hint={t.salesHint}
        />
        <Figure {...counted('delivered', now.delivered, before.delivered)} />
        <Figure
          id="average"
          label={t.figures.average}
          value={average[0] === null ? t.none : amount(average[0], s.currency)}
          before={average[1] === null ? null : amount(average[1], s.currency)}
          moved={
            average[0] === null || average[1] === null
              ? null
              : [BigInt(average[0]), BigInt(average[1])]
          }
          {...(average[0] === null ? { hint: t.noAverage } : {})}
        />
        <Figure {...counted('lost', lost(now), lost(before))} lessIsBetter hint={t.lostHint} />
        <Figure {...counted('customers', customers.current.total, customers.previous.total)} />
        <Figure
          {...counted('newCustomers', customers.current.new, customers.previous.new)}
          hint={t.newHint}
        />
      </dl>
    </Card>
  );
}

function PerDay({ sales: s }: Props) {
  const t = useT().insights;
  const locale = useLocale();
  // The dates are the market's own calendar days already: shown as they are, in no zone.
  const format = (options: Intl.DateTimeFormatOptions) => {
    const f = new Intl.DateTimeFormat(intlLocale(locale), { ...options, timeZone: 'UTC' });
    return (date: string) => f.format(new Date(`${date}T00:00:00Z`));
  };
  const long = format({ weekday: 'short', day: 'numeric', month: 'short' });
  // Arabic has no short names for the days: a week of them does not fit a phone.
  const short = format(
    s.days <= 7 && locale !== 'ar' ? { weekday: 'short' } : { day: 'numeric', month: 'numeric' },
  );
  // About five labels, or every day of a week.
  const every = s.days <= 7 ? 1 : Math.ceil(s.days / 35) * 7;
  const last = s.byDay.length - 1;
  const columns = s.byDay.map((d, i) => ({
    key: d.date,
    // Counted back from the end, so that the newest day always has its label.
    tick: (last - i) % every === 0 ? short(d.date) : '',
    value: BigInt(d.salesMinor),
    title: `${long(d.date)} · ${t.delivered(d.delivered)}`,
    detail: amount(d.salesMinor, s.currency),
  }));
  const whole = 10n ** BigInt(s.currency.exponent);
  const compact = new Intl.NumberFormat(intlLocale(locale), {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  return (
    <Card title={`${t.perDay} (${s.currency.code})`} data-testid="insights-per-day">
      {s.current.salesMinor === '0' ? (
        <Empty icon="chart">{t.perDayEmpty}</Empty>
      ) : (
        <>
          <ColumnChart
            // Another period starts with no day pointed at.
            key={`${s.from}/${s.to}`}
            label={t.perDay}
            columns={columns}
            unit={whole}
            axis={(minor) => compact.format(minor / whole)}
          />
          <AsTable head={[t.day, t.figures.sales]} rows={columns} />
        </>
      )}
    </Card>
  );
}

function Hours({ sales: s }: Props) {
  const t = useT().insights;
  const clock = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;
  const columns = s.byHour.map((h) => ({
    key: String(h.hour),
    tick: h.hour % 6 === 0 ? clock(h.hour) : '',
    value: BigInt(h.placed),
    title: `${clock(h.hour)}–${clock(h.hour + 1)}`,
    detail: t.placed(h.placed),
  }));
  return (
    <Card title={t.hours} data-testid="insights-hours">
      {s.current.placed === 0 ? (
        <Empty icon="clock">{t.hoursEmpty}</Empty>
      ) : (
        <>
          <p className="-mt-2 ws-body-sm ws-muted">{t.hoursIntro}</p>
          <ColumnChart label={t.hours} columns={columns} unit={1n} axis={String} />
          <AsTable head={[t.time, t.orders]} rows={columns.filter((c) => c.value > 0n)} />
        </>
      )}
    </Card>
  );
}

function useNamed() {
  const ar = useLocale() === 'ar';
  return (name: string, nameAr: string | null) => (ar && nameAr) || name;
}

function StoreName({
  row,
  onStore,
}: Pick & { row: { storeId: string; storeName: string; storeNameAr: string | null } }) {
  const t = useT().insights;
  const name = useNamed()(row.storeName, row.storeNameAr);
  return (
    <button
      type="button"
      className="link text-start"
      title={t.onlyStore(name)}
      onClick={() => onStore(row.storeId)}
    >
      <bdi>{name}</bdi>
    </button>
  );
}

/** How much of the longest line a line has. Decoration: the number is beside it. */
function Meter({ percent, children }: { percent: number; children: ReactNode }) {
  return (
    <>
      {children}
      <div className="ws-meter mt-2" aria-hidden>
        <span className="bg-primary!" style={{ inlineSize: `${percent}%` }} />
      </div>
    </>
  );
}

function BestStores({ sales: s, onStore }: Props & Pick) {
  const t = useT().insights;
  const most = BigInt(s.bestStores[0]?.salesMinor ?? 0);
  return (
    <Card title={t.bestStores} data-testid="insights-best-stores">
      {s.bestStores.length === 0 ? (
        <Empty icon="store">{t.bestStoresEmpty}</Empty>
      ) : (
        <Table
          head={[
            t.store,
            { label: t.orders, end: true },
            { label: `${t.figures.sales} (${s.currency.code})`, end: true },
          ]}
        >
          {s.bestStores.map((row) => (
            <tr key={row.storeId}>
              <td className="w-full">
                <Meter percent={share(BigInt(row.salesMinor), most)}>
                  <StoreName row={row} onStore={onStore} />
                </Meter>
              </td>
              <td className="ws-end">{count(row.delivered)}</td>
              <td className="ws-end whitespace-nowrap">
                <bdi>{formatMinor(row.salesMinor, s.currency.exponent)}</bdi>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

function LostStores({ sales: s, onStore }: Props & Pick) {
  const t = useT().insights;
  return (
    <Card title={t.lostStores} data-testid="insights-lost-stores">
      {s.lostStores.length === 0 ? (
        <Empty icon="check">{t.lostStoresEmpty}</Empty>
      ) : (
        <>
          <p className="-mt-2 mb-2 ws-body-sm ws-muted">{t.lostHint}</p>
          <Table head={[t.store, { label: t.lost, end: true }]}>
            {s.lostStores.map((row) => (
              <tr key={row.storeId}>
                <td className="w-full">
                  <StoreName row={row} onStore={onStore} />
                </td>
                <td className="ws-end whitespace-nowrap">
                  {t.lostOf(count(row.lost), count(row.placed))}
                </td>
              </tr>
            ))}
          </Table>
        </>
      )}
    </Card>
  );
}

function Products({ sales: s }: Props) {
  const t = useT().insights;
  const named = useNamed();
  const most = BigInt(s.products[0]?.quantity ?? 0);
  return (
    <Card title={t.products} data-testid="insights-products">
      {s.products.length === 0 ? (
        <Empty icon="pot">{t.productsEmpty}</Empty>
      ) : (
        <Table
          head={[
            t.product,
            t.store,
            { label: t.sold, end: true },
            { label: `${t.figures.sales} (${s.currency.code})`, end: true },
          ]}
        >
          {s.products.map((p, i) => (
            // Two lines may share a name and a store: a product keeps the name it was sold under.
            <tr key={i}>
              <td className="w-1/2">
                <Meter percent={share(BigInt(p.quantity), most)}>
                  <bdi>{named(p.name, p.nameAr)}</bdi>
                </Meter>
              </td>
              <td>
                <bdi>{named(p.storeName, p.storeNameAr)}</bdi>
              </td>
              <td className="ws-end">{count(p.quantity)}</td>
              <td className="ws-end whitespace-nowrap">
                <bdi>{formatMinor(p.salesMinor, s.currency.exponent)}</bdi>
              </td>
            </tr>
          ))}
        </Table>
      )}
    </Card>
  );
}

const OUTCOMES = [
  'placed',
  'delivered',
  'open',
  'rejected',
  'unanswered',
  'cancelled',
  'notDelivered',
] as const;
const ENDED = {
  REJECTED: 'rejected',
  EXPIRED: 'unanswered',
  CANCELLED: 'cancelled',
  FULFILLMENT_FAILED: 'notDelivered',
} as const;

function Outcomes({ sales: s }: Props) {
  const t = useT().insights;
  return (
    <Card title={t.outcomes} data-testid="insights-outcomes">
      <Lines
        id="outcome"
        rows={OUTCOMES.map((key) => ({
          key,
          label: t.outcome[key],
          value: s.current[key],
          before: s.previous[key],
        }))}
      />
      <h3 className="mt-5 ws-title-sm">{t.why}</h3>
      {s.closures.length === 0 ? (
        <p className="mt-2 ws-body-sm ws-muted">{t.whyEmpty}</p>
      ) : (
        <dl className="divide-y divide-border" data-testid="insights-reasons">
          {s.closures.map((c) => (
            <div
              key={`${c.status}/${c.reason}`}
              className="flex items-baseline justify-between gap-4 py-2"
            >
              <dt>
                {t.reasons[c.reason] ?? <bdi>{c.reason}</bdi>}
                <span className="block ws-caption ws-muted">{t.outcome[ENDED[c.status]]}</span>
              </dt>
              <dd className="ws-num font-medium">{count(c.count)}</dd>
            </div>
          ))}
        </dl>
      )}
    </Card>
  );
}

function Customers({ sales: { customers } }: Props) {
  const t = useT().insights;
  const { current: now, previous: before } = customers;
  return (
    <Card title={t.customers} data-testid="insights-customers">
      <Lines
        id="customers"
        rows={[
          { key: 'total', label: t.figures.customers, value: now.total, before: before.total },
          { key: 'new', label: t.figures.newCustomers, value: now.new, before: before.new },
          {
            key: 'returning',
            label: t.returning,
            value: now.returning,
            before: before.returning,
          },
          { key: 'repeat', label: t.repeat, value: now.repeat, before: before.repeat },
        ]}
      />
    </Card>
  );
}
