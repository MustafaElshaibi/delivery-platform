import type { components } from '@dp/api-client';
import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useState } from 'react';
import { type Column, ColumnChart } from '../../components/column-chart';
import { Alert, Card, Empty, Loading } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { useBranch } from '../../lib/branch';
import { formatMinor, formatMoney } from '../../lib/money';
import { change, SALES_PERIODS, type SalesPeriod, share, wholeMinutes } from '../../lib/sales';
import { useHydrated } from '../../lib/use-hydrated';
import { listReviews } from '../../server/reviews.functions';
import { getSales } from '../../server/sales.functions';

type Sales = components['schemas']['StoreSalesDto'];

/** How one branch sells: for its owner and managers (T-MERCHANT-011). Read only. */
export const Route = createFileRoute('/_authed/stores/$storeId/sales')({ component: SalesPage });

function SalesPage() {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const [days, setDays] = useState<SalesPeriod>(7);
  const fetchSales = useServerFn(getSales);
  const allowed = can('sales.view');
  const query = useQuery({
    queryKey: ['sales', storeId, days],
    queryFn: () => fetchSales({ data: { storeId, days } }),
    enabled: allowed,
    // The day goes on while the page is open; the last figures stay until the next ones arrive.
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });

  if (!store.data?.ok) return null;
  if (!allowed) return <Alert>{t.sales.notAllowed}</Alert>;

  return (
    <div className="space-y-6">
      <div className="ws-segments max-w-md" role="group" aria-label={t.sales.period}>
        {SALES_PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={p === days}
            disabled={!hydrated}
            onClick={() => setDays(p)}
          >
            {t.sales.periods[p]}
          </button>
        ))}
      </div>
      {query.isPending ? (
        <Loading shape="table">{t.common.loading}</Loading>
      ) : query.isError ? (
        <Alert>{t.sales.loadFailed}</Alert>
      ) : !query.data.ok ? (
        <Alert>{describe(query.data.error)}</Alert>
      ) : (
        <div
          className={`space-y-6 ${query.isPlaceholderData ? 'opacity-60' : ''}`}
          aria-busy={query.isPlaceholderData}
        >
          <Figures sales={query.data.value} />
          {query.data.value.days > 1 && <PerDay sales={query.data.value} />}
          <div className="grid items-start gap-6 lg:grid-cols-2">
            <div className="space-y-6">
              <Products sales={query.data.value} />
              <Outcomes sales={query.data.value} />
            </div>
            <div className="space-y-6">
              <Hours sales={query.data.value} />
              <Service sales={query.data.value} storeId={storeId} />
            </div>
          </div>
          <p className="max-w-3xl ws-body-sm ws-muted">{t.sales.note}</p>
        </div>
      )}
    </div>
  );
}

function Figures({ sales: s }: { sales: Sales }) {
  const t = useT();
  const { current: now, previous: before } = s;
  const money = (minor: string) => formatMoney(minor, s.currency);
  const lost = (x: Sales['current']) => x.rejected + x.unanswered;
  return (
    <Card data-testid="sales-figures">
      <p className="mb-4 ws-body-sm ws-muted">{t.sales.compared[s.days as SalesPeriod]}</p>
      <dl className="grid gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
        <Figure
          id="sales"
          label={t.sales.figures.sales}
          value={money(now.salesMinor)}
          before={money(before.salesMinor)}
          percent={change(BigInt(now.salesMinor), BigInt(before.salesMinor))}
          hint={t.sales.salesHint}
        />
        <Figure
          id="delivered"
          label={t.sales.figures.delivered}
          value={String(now.delivered)}
          before={String(before.delivered)}
          percent={change(BigInt(now.delivered), BigInt(before.delivered))}
        />
        <Figure
          id="average"
          label={t.sales.figures.average}
          value={now.averageOrderMinor === null ? '—' : money(now.averageOrderMinor)}
          before={before.averageOrderMinor === null ? null : money(before.averageOrderMinor)}
          percent={
            now.averageOrderMinor === null || before.averageOrderMinor === null
              ? null
              : change(BigInt(now.averageOrderMinor), BigInt(before.averageOrderMinor))
          }
          {...(now.averageOrderMinor === null ? { hint: t.sales.noAverage } : {})}
        />
        <Figure
          id="lost"
          label={t.sales.figures.lost}
          value={String(lost(now))}
          before={String(lost(before))}
          percent={change(BigInt(lost(now)), BigInt(lost(before)))}
          lessIsBetter
          hint={t.sales.lostHint}
        />
      </dl>
    </Card>
  );
}

function Figure({
  id,
  label,
  value,
  before,
  percent,
  lessIsBetter = false,
  hint,
}: {
  id: string;
  label: string;
  value: string;
  before: string | null;
  percent: number | null;
  lessIsBetter?: boolean;
  hint?: string;
}) {
  const t = useT();
  const good = percent === null || percent === 0 ? null : percent > 0 !== lessIsBetter;
  return (
    <div className="flex flex-col gap-1" data-testid={`figure-${id}`}>
      <dt className="ws-body-sm">{label}</dt>
      <dd className="ws-title-lg">
        <bdi>{value}</bdi>
      </dd>
      {before !== null && (
        <dd className="flex flex-wrap gap-x-2 ws-body-sm ws-muted">
          {percent !== null && (
            <bdi
              dir="ltr"
              className={`font-medium ${good === null ? '' : good ? 'text-success' : 'text-danger'}`}
            >
              {percent > 0 ? '+' : percent < 0 ? '−' : ''}
              {Math.abs(percent)}%
            </bdi>
          )}
          <span>
            {t.sales.before} <bdi>{before}</bdi>
          </span>
        </dd>
      )}
      {hint && <dd className="ws-caption ws-muted">{hint}</dd>}
    </div>
  );
}

/** The same numbers as a table: for a screen reader, and for whoever wants them exactly. */
function AsTable({ head, rows }: { head: [string, string]; rows: Column[] }) {
  const t = useT();
  return (
    <details className="mt-3">
      <summary className="link inline-flex min-h-11 cursor-pointer items-center ws-body-sm">
        {t.sales.asTable}
      </summary>
      <div className="max-h-80 overflow-auto">
        <table className="ws-table">
          <thead>
            <tr>
              <th scope="col">{head[0]}</th>
              <th scope="col" className="ws-end">
                {head[1]}
              </th>
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key}>
                <td>{r.title}</td>
                <td className="ws-end">
                  <bdi>{r.detail}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

function PerDay({ sales: s }: { sales: Sales }) {
  const t = useT();
  const locale = useLocale();
  // The dates are the branch's own calendar days already: shown as they are, in no zone.
  const format = (options: Intl.DateTimeFormatOptions) => {
    const f = new Intl.DateTimeFormat(intlLocale(locale), { ...options, timeZone: 'UTC' });
    return (date: string) => f.format(new Date(`${date}T00:00:00Z`));
  };
  const long = format({ weekday: 'short', day: 'numeric', month: 'short' });
  // Arabic has no short names for the days: a week of them does not fit a phone.
  const short = format(
    s.days === 7 && locale !== 'ar' ? { weekday: 'short' } : { day: 'numeric', month: 'numeric' },
  );
  const every = s.days === 7 ? 1 : s.days === 30 ? 7 : 21;
  const last = s.byDay.length - 1;
  const columns = s.byDay.map((d, i) => ({
    key: d.date,
    // Counted back from today, so that the newest day always has its label.
    tick: (last - i) % every === 0 ? short(d.date) : '',
    value: BigInt(d.salesMinor),
    title: `${long(d.date)} · ${t.sales.delivered(d.delivered)}`,
    detail: formatMoney(d.salesMinor, s.currency),
  }));
  const whole = 10n ** BigInt(s.currency.exponent);
  const compact = new Intl.NumberFormat(intlLocale(locale), {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  return (
    <Card title={`${t.sales.perDay} (${s.currency.code})`} data-testid="sales-per-day">
      {s.current.salesMinor === '0' ? (
        <Empty icon="chart">{t.sales.perDayEmpty}</Empty>
      ) : (
        <>
          <ColumnChart
            label={t.sales.perDay}
            columns={columns}
            unit={whole}
            axis={(minor) => compact.format(minor / whole)}
          />
          <AsTable head={[t.sales.day, t.sales.figures.sales]} rows={columns} />
        </>
      )}
    </Card>
  );
}

function Hours({ sales: s }: { sales: Sales }) {
  const t = useT();
  const clock = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;
  const columns = s.byHour.map((h) => ({
    key: String(h.hour),
    tick: h.hour % 6 === 0 ? clock(h.hour) : '',
    value: BigInt(h.placed),
    title: t.sales.hour(clock(h.hour), clock(h.hour + 1)),
    detail: t.sales.placed(h.placed),
  }));
  return (
    <Card title={t.sales.hours} data-testid="sales-hours">
      {s.current.placed === 0 ? (
        <Empty icon="clock">{t.sales.hoursEmpty}</Empty>
      ) : (
        <>
          <p className="-mt-2 ws-body-sm ws-muted">{t.sales.hoursIntro}</p>
          <ColumnChart label={t.sales.hours} columns={columns} unit={1n} axis={String} />
          <AsTable
            head={[t.sales.time, t.sales.orders]}
            rows={columns.filter((c) => c.value > 0n)}
          />
        </>
      )}
    </Card>
  );
}

function Products({ sales: s }: { sales: Sales }) {
  const t = useT();
  const locale = useLocale();
  const most = BigInt(s.products[0]?.quantity ?? 0);
  return (
    <Card title={t.sales.products} data-testid="sales-products">
      {s.products.length === 0 ? (
        <Empty icon="pot">{t.sales.productsEmpty}</Empty>
      ) : (
        <table className="ws-table">
          <thead>
            <tr>
              <th scope="col">{t.sales.product}</th>
              <th scope="col" className="ws-end">
                {t.sales.sold}
              </th>
              <th scope="col" className="ws-end">
                {t.sales.figures.sales}
              </th>
            </tr>
          </thead>
          <tbody>
            {s.products.map((p, i) => (
              <tr key={i}>
                <td className="w-full">
                  <bdi>{(locale === 'ar' && p.nameAr) || p.name}</bdi>
                  <div className="ws-meter mt-2" aria-hidden>
                    <span
                      className="bg-primary!"
                      style={{ inlineSize: `${share(BigInt(p.quantity), most)}%` }}
                    />
                  </div>
                </td>
                <td className="ws-end">{p.quantity}</td>
                <td className="ws-end whitespace-nowrap">
                  <bdi>{formatMinor(p.salesMinor, s.currency.exponent)}</bdi>
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </Card>
  );
}

const OUTCOMES = [
  'delivered',
  'open',
  'rejected',
  'unanswered',
  'cancelled',
  'notDelivered',
] as const;

function Line({ label, children, id }: { label: ReactNode; children: ReactNode; id?: string }) {
  return (
    <div className="flex items-baseline justify-between gap-4 py-2" data-testid={id}>
      <dt>{label}</dt>
      <dd className="ws-num font-medium">{children}</dd>
    </div>
  );
}

function Outcomes({ sales: s }: { sales: Sales }) {
  const t = useT();
  return (
    <Card title={t.sales.outcomes} data-testid="sales-outcomes">
      <dl className="divide-y divide-border">
        <Line label={<strong>{t.sales.outcome.placed}</strong>} id="outcome-placed">
          {s.current.placed}
        </Line>
        {OUTCOMES.map((o) => (
          <Line key={o} label={t.sales.outcome[o]} id={`outcome-${o}`}>
            {s.current[o]}
          </Line>
        ))}
      </dl>
      {s.rejections.length > 0 && (
        <>
          <h3 className="mt-5 ws-title-sm">{t.sales.whyRejected}</h3>
          <dl className="divide-y divide-border">
            {s.rejections.map((r) => (
              <Line key={r.reason} label={t.orders.rejectReasons[r.reason] ?? r.reason}>
                {r.count}
              </Line>
            ))}
          </dl>
        </>
      )}
    </Card>
  );
}

/** How the store serves: its average times, and what customers think of it. */
function Service({ sales: s, storeId }: { sales: Sales; storeId: string }) {
  const t = useT();
  const { can } = useBranch(storeId);
  const fetchReviews = useServerFn(listReviews);
  const reviews = useQuery({
    queryKey: ['rating', storeId],
    queryFn: () => fetchReviews({ data: { storeId } }),
    enabled: can('reviews.view'),
  });
  const rating = reviews.data?.ok ? reviews.data.value.rating : undefined;
  const time = (seconds: number | null) =>
    seconds === null ? t.sales.noTimes : t.sales.minutes(wholeMinutes(seconds));
  return (
    <Card title={t.sales.speed} data-testid="sales-service">
      <dl className="divide-y divide-border">
        <Line label={t.sales.answer}>{time(s.current.answerSeconds)}</Line>
        <Line label={t.sales.prepare}>{time(s.current.prepareSeconds)}</Line>
        {rating !== undefined && (
          <Line label={t.sales.rating}>
            <Link to="/stores/$storeId/reviews" params={{ storeId }} className="link">
              {rating ? t.reviews.summary(rating.average, rating.count) : t.reviews.noRating}
            </Link>
          </Line>
        )}
      </dl>
    </Card>
  );
}
