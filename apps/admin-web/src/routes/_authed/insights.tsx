import { keepPreviousData, useQuery, type UseQueryResult } from '@tanstack/react-query';
import { createFileRoute, Link, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode } from 'react';
import { StoreField } from '../../components/choices';
import { type Column, ColumnChart } from '../../components/column-chart';
import { MarketSelect, useMarketChoice } from '../../components/finance';
import { ReportButton } from '../../components/report';
import {
  Alert,
  Button,
  Card,
  Empty,
  Loading,
  PageHead,
  SelectField,
  TextField,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import {
  change,
  INSIGHTS_PERIODS,
  insightsSearch,
  type InsightsSearch,
  periodOf,
  rate,
  share,
  wholeMinutes,
} from '../../lib/insights';
import { moneyText } from '../../lib/finance';
import { formatMinor } from '../../lib/money';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import {
  type InsightsDelivery,
  insightsDelivery,
  type InsightsSales,
  insightsSales,
} from '../../server/insights.functions';
import type { Result } from '../../server/call';
import { policySubjects } from '../../server/policies.functions';

/** How a market does (T-WEB-020). Read only; the figures are computed by the API. */
export const Route = createFileRoute('/_authed/insights')({
  validateSearch: insightsSearch,
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'insights.read')) throw redirect({ to: '/' });
  },
  component: InsightsPage,
});

type Question = { marketId: string; cityId?: string; storeId?: string } & ReturnType<
  typeof periodOf
>;

function InsightsPage() {
  const t = useT().insights;
  const search = Route.useSearch();
  const navigate = useNavigate({ from: Route.fullPath });
  const { profile } = Route.useRouteContext();
  const hydrated = useHydrated();
  const { marketId, several } = useMarketChoice(search.marketId);
  const view = search.view ?? 'sales';
  const set = (next: Partial<InsightsSearch>) =>
    void navigate({ search: (now) => ({ ...now, ...next }), replace: true });
  const byDates = Boolean(search.from && search.to);
  const question: Question | undefined = marketId
    ? {
        marketId,
        ...(search.cityId ? { cityId: search.cityId } : {}),
        ...(search.storeId ? { storeId: search.storeId } : {}),
        ...periodOf(search),
      }
    : undefined;
  const fetchSales = useServerFn(insightsSales);
  const fetchDelivery = useServerFn(insightsDelivery);
  // The day goes on while the page is open; the last figures stay until the next ones arrive.
  const shared = { staleTime: 60_000, placeholderData: keepPreviousData };
  const sales = useQuery({
    ...shared,
    queryKey: ['insights', 'sales', question],
    queryFn: () => fetchSales({ data: question! }),
    enabled: Boolean(question) && view === 'sales',
  });
  const delivery = useQuery({
    ...shared,
    queryKey: ['insights', 'delivery', question],
    queryFn: () => fetchDelivery({ data: question! }),
    enabled: Boolean(question) && view === 'delivery',
  });
  const answer = (view === 'sales' ? sales : delivery).data;
  const shownDays = answer?.ok ? { from: answer.value.from, to: answer.value.to } : undefined;

  return (
    <div className="space-y-5">
      <PageHead
        title={t.nav}
        intro={t.intro}
        actions={
          question && (
            <ReportButton
              question={{ report: `insights-${view}`, ...question }}
              canDesign={hasPermission(profile, 'branding.manage')}
            />
          )
        }
      />
      <Card data-testid="insights-choices">
        <div className="grid items-start gap-4 sm:grid-cols-2 lg:grid-cols-3">
          {several && (
            <MarketSelect
              value={marketId}
              onChange={(id) => set({ marketId: id, cityId: undefined, storeId: undefined })}
            />
          )}
          {marketId && (
            <>
              <CityChoice
                marketId={marketId}
                value={search.cityId}
                // A branch already says where it is.
                onChange={(cityId) => set({ cityId, storeId: undefined })}
              />
              <StoreField
                label={t.store}
                marketId={marketId}
                value={search.storeId}
                empty={t.allStores}
                onChange={(storeId) => set({ storeId, cityId: undefined })}
              />
            </>
          )}
        </div>
        <div className="mt-4 flex flex-wrap items-end gap-4">
          <div className="ws-segments w-full max-w-xl" role="group" aria-label={t.period}>
            {INSIGHTS_PERIODS.map((p) => (
              <button
                key={p}
                type="button"
                aria-pressed={!byDates && (search.days ?? 7) === p}
                disabled={!hydrated}
                onClick={() => set({ days: p, from: undefined, to: undefined })}
              >
                {t.periods[p]}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={byDates}
              // Starts from the days on the screen, which the API chose on the market's clock.
              disabled={!hydrated || (!byDates && !shownDays)}
              onClick={() => shownDays && set({ days: undefined, ...shownDays })}
            >
              {t.dates}
            </button>
          </div>
          {byDates && (
            <div className="grid w-full max-w-md grid-cols-2 gap-3">
              <TextField
                label={t.from}
                type="date"
                disabled={!hydrated}
                value={search.from}
                max={search.to}
                onChange={(e) => e.target.value && set({ from: e.target.value })}
              />
              <TextField
                label={t.to}
                type="date"
                disabled={!hydrated}
                value={search.to}
                min={search.from}
                onChange={(e) => e.target.value && set({ to: e.target.value })}
              />
            </div>
          )}
        </div>
      </Card>
      <div className="ws-segments max-w-xl" role="group" aria-label={t.view}>
        {(['sales', 'delivery'] as const).map((v) => (
          <button
            key={v}
            type="button"
            aria-pressed={v === view}
            disabled={!hydrated}
            onClick={() => set({ view: v })}
          >
            {t.views[v]}
          </button>
        ))}
      </div>
      {!question ? (
        <Card>
          <Empty icon="chart">{t.chooseMarket}</Empty>
        </Card>
      ) : view === 'sales' ? (
        <Answered query={sales}>{(s) => <SalesView sales={s} />}</Answered>
      ) : (
        <Answered query={delivery}>{(d) => <DeliveryView delivery={d} />}</Answered>
      )}
    </div>
  );
}

/** The cities of the market, from the list that Finance may read too. Not shown for only one. */
function CityChoice({
  marketId,
  value,
  onChange,
}: {
  marketId: string;
  value: string | undefined;
  onChange: (id: string | undefined) => void;
}) {
  const t = useT().insights;
  const fetchCities = useServerFn(policySubjects);
  const cities = useQuery({
    queryKey: ['admin-policy-subjects', 'CITY'],
    queryFn: () => fetchCities({ data: { scope: 'CITY' } }),
  });
  const own = cities.data?.ok ? cities.data.value.filter((c) => c.marketId === marketId) : [];
  if (own.length < 2 && !value) return null;
  return (
    <SelectField
      label={t.city}
      value={value ?? ''}
      onChange={(e) => onChange(e.target.value || undefined)}
    >
      <option value="">{t.allCities}</option>
      {own.map((c) => (
        <option key={c.id} value={c.id}>
          {c.label}
        </option>
      ))}
    </SelectField>
  );
}

/** One view: the days it covers above its figures, or why there are none. */
function Answered<T extends { from: string; to: string; timezone: string }>({
  query,
  children,
}: {
  query: UseQueryResult<Result<T>>;
  children: (value: T) => ReactNode;
}) {
  const t = useT();
  const describe = useDescribeError();
  const day = useDay({ day: 'numeric', month: 'long', year: 'numeric' });
  if (query.isPending) return <Loading>{t.common.loading}</Loading>;
  if (query.isError) {
    return (
      <Alert>
        {t.insights.loadFailed}{' '}
        <Button variant="quiet" size="sm" onClick={() => void query.refetch()}>
          {t.insights.retry}
        </Button>
      </Alert>
    );
  }
  if (!query.data.ok) return <Alert>{describe(query.data.error)}</Alert>;
  const { value } = query.data;
  return (
    <div
      className={`space-y-5 ${query.isPlaceholderData ? 'opacity-60' : ''}`}
      aria-busy={query.isPlaceholderData}
      data-testid="insights-answer"
    >
      <p className="ws-body-sm ws-muted">
        <strong className="text-text">{t.insights.covers(day(value.from), day(value.to))}</strong>
        {' · '}
        {t.insights.clock(value.timezone)}
      </p>
      {children(value)}
    </div>
  );
}

/** A calendar day of the market, shown as it is, in no zone. */
function useDay(options: Intl.DateTimeFormatOptions) {
  const f = new Intl.DateTimeFormat(intlLocale(useLocale()), { ...options, timeZone: 'UTC' });
  return (date: string) => f.format(new Date(`${date}T00:00:00Z`));
}

const useName = () => {
  const locale = useLocale();
  return (name: string, nameAr: string | null) => (locale === 'ar' && nameAr) || name;
};

function SalesView({ sales: s }: { sales: InsightsSales }) {
  const t = useT().insights;
  return (
    <>
      <SalesFigures sales={s} />
      {s.days > 1 && <PerDay sales={s} />}
      <div className="grid items-start gap-5 xl:grid-cols-2">
        <Stores sales={s} kind="best" />
        <Stores sales={s} kind="lost" />
        <Products sales={s} />
        <Hours sales={s} />
        <Outcomes sales={s} />
        <Customers sales={s} />
      </div>
      <p className="max-w-3xl ws-body-sm ws-muted">{t.salesNote}</p>
    </>
  );
}

function SalesFigures({ sales: s }: { sales: InsightsSales }) {
  const t = useT().insights;
  const { current: now, previous: before } = s;
  const money = (minor: string) => moneyText(minor, s.currency.code, s.currency.exponent);
  const lost = (x: InsightsSales['current']) => x.rejected + x.unanswered;
  return (
    <Card data-testid="insights-figures">
      <dl className="grid gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
        <Figure
          id="sales"
          label={t.figures.sales}
          value={money(now.salesMinor)}
          before={money(before.salesMinor)}
          percent={change(BigInt(now.salesMinor), BigInt(before.salesMinor))}
          hint={t.salesHint}
        />
        <CountFigure
          id="delivered"
          label={t.figures.delivered}
          now={now.delivered}
          before={before.delivered}
        />
        <Figure
          id="average"
          label={t.figures.average}
          value={now.averageOrderMinor === null ? '—' : money(now.averageOrderMinor)}
          before={before.averageOrderMinor === null ? null : money(before.averageOrderMinor)}
          percent={
            now.averageOrderMinor === null || before.averageOrderMinor === null
              ? null
              : change(BigInt(now.averageOrderMinor), BigInt(before.averageOrderMinor))
          }
          {...(now.averageOrderMinor === null ? { hint: t.noAverage } : {})}
        />
        <CountFigure
          id="lost"
          label={t.figures.lost}
          now={lost(now)}
          before={lost(before)}
          lessIsBetter
          hint={t.lostHint}
        />
      </dl>
    </Card>
  );
}

function CountFigure({
  now,
  before,
  ...rest
}: {
  id: string;
  label: string;
  now: number;
  before: number;
  lessIsBetter?: boolean;
  hint?: string;
}) {
  return (
    <Figure
      {...rest}
      value={String(now)}
      before={String(before)}
      percent={change(BigInt(now), BigInt(before))}
    />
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
            {t.insights.before} <bdi>{before}</bdi>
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
        {t.insights.asTable}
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

function PerDay({ sales: s }: { sales: InsightsSales }) {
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
    s.days <= 7 && locale !== 'ar' ? { weekday: 'short' } : { day: 'numeric', month: 'numeric' },
  );
  const every = s.days <= 7 ? 1 : s.days <= 35 ? 7 : 21;
  const last = s.byDay.length - 1;
  const columns = s.byDay.map((d, i) => ({
    key: d.date,
    // Counted back from the last day, so that the newest day always has its label.
    tick: (last - i) % every === 0 ? short(d.date) : '',
    value: BigInt(d.salesMinor),
    title: `${long(d.date)} · ${t.insights.delivered(d.delivered)}`,
    detail: moneyText(d.salesMinor, s.currency.code, s.currency.exponent),
  }));
  const whole = 10n ** BigInt(s.currency.exponent);
  const compact = new Intl.NumberFormat(intlLocale(locale), {
    notation: 'compact',
    maximumFractionDigits: 1,
  });
  return (
    <Card title={`${t.insights.perDay} (${s.currency.code})`} data-testid="sales-per-day">
      {s.current.salesMinor === '0' ? (
        <Empty icon="chart">{t.insights.perDayEmpty}</Empty>
      ) : (
        <>
          <ColumnChart
            label={t.insights.perDay}
            columns={columns}
            unit={whole}
            axis={(minor) => compact.format(minor / whole)}
          />
          <AsTable head={[t.insights.day, t.insights.figures.sales]} rows={columns} />
        </>
      )}
    </Card>
  );
}

function Hours({ sales: s }: { sales: InsightsSales }) {
  const t = useT();
  const clock = (hour: number) => `${String(hour % 24).padStart(2, '0')}:00`;
  const columns = s.byHour.map((h) => ({
    key: String(h.hour),
    tick: h.hour % 6 === 0 ? clock(h.hour) : '',
    value: BigInt(h.placed),
    title: t.insights.hour(clock(h.hour), clock(h.hour + 1)),
    detail: t.insights.placed(h.placed),
  }));
  return (
    <Card title={t.insights.hours} data-testid="sales-hours">
      {s.current.placed === 0 ? (
        <Empty icon="clock">{t.insights.hoursEmpty}</Empty>
      ) : (
        <>
          <p className="-mt-2 ws-body-sm ws-muted">{t.insights.hoursIntro}</p>
          <ColumnChart label={t.insights.hours} columns={columns} unit={1n} axis={String} />
          <AsTable
            head={[t.insights.time, t.insights.orders]}
            rows={columns.filter((c) => c.value > 0n)}
          />
        </>
      )}
    </Card>
  );
}

/** The branches that sell most, or that lose most orders; a name shows the figures of that branch. */
function Stores({ sales: s, kind }: { sales: InsightsSales; kind: 'best' | 'lost' }) {
  const t = useT().insights;
  const name = useName();
  const best = kind === 'best';
  const stores = best ? s.bestStores : s.lostStores;
  return (
    <Card title={best ? t.bestStores : t.lostStores} data-testid={`insights-${kind}-stores`}>
      {stores.length === 0 ? (
        <Empty icon="store">{best ? t.bestStoresEmpty : t.lostStoresEmpty}</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">{t.store}</th>
                <th scope="col" className="ws-end">
                  {best ? t.figures.delivered : t.lostOf}
                </th>
                {best && (
                  <th scope="col" className="ws-end">
                    {t.figures.sales} ({s.currency.code})
                  </th>
                )}
              </tr>
            </thead>
            <tbody>
              {stores.map((x) => (
                <tr key={x.storeId}>
                  <td className="w-full">
                    <Link
                      from={Route.fullPath}
                      to="."
                      search={(now) => ({ ...now, storeId: x.storeId, cityId: undefined })}
                      className="link"
                    >
                      <bdi>{name(x.storeName, x.storeNameAr)}</bdi>
                    </Link>
                  </td>
                  <td className="ws-end whitespace-nowrap">
                    {best ? (
                      x.delivered
                    ) : (
                      <>
                        {x.lost} / {x.placed}{' '}
                        <span className="ws-muted">({rate(x.lost, x.placed)}%)</span>
                      </>
                    )}
                  </td>
                  {best && (
                    <td className="ws-end whitespace-nowrap">
                      <bdi>{formatMinor(x.salesMinor, s.currency.exponent)}</bdi>
                    </td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

function Products({ sales: s }: { sales: InsightsSales }) {
  const t = useT().insights;
  const name = useName();
  const most = BigInt(s.products[0]?.quantity ?? 0);
  return (
    <Card title={t.products} data-testid="insights-products">
      {s.products.length === 0 ? (
        <Empty icon="pot">{t.productsEmpty}</Empty>
      ) : (
        <div className="overflow-x-auto">
          <table className="ws-table">
            <thead>
              <tr>
                <th scope="col">{t.product}</th>
                <th scope="col" className="ws-end">
                  {t.sold}
                </th>
                <th scope="col" className="ws-end">
                  {t.figures.sales} ({s.currency.code})
                </th>
              </tr>
            </thead>
            <tbody>
              {s.products.map((p, i) => (
                <tr key={i}>
                  <td className="w-full">
                    <bdi>{name(p.name, p.nameAr)}</bdi>
                    <div className="ws-caption ws-muted">
                      <bdi>{name(p.storeName, p.storeNameAr)}</bdi>
                    </div>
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
        </div>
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

function Outcomes({ sales: s }: { sales: InsightsSales }) {
  const t = useT().insights;
  return (
    <Card title={t.outcomes} data-testid="insights-outcomes">
      <dl className="divide-y divide-border">
        <Line label={<strong>{t.outcome.placed}</strong>} id="outcome-placed">
          {s.current.placed}
        </Line>
        {OUTCOMES.map((o) => (
          <Line key={o} label={t.outcome[o]} id={`outcome-${o}`}>
            {s.current[o]}
          </Line>
        ))}
      </dl>
      {s.closures.length > 0 && (
        <>
          <h3 className="mt-5 ws-title-sm">{t.closures}</h3>
          <dl className="divide-y divide-border">
            {s.closures.map((c) => (
              <Line
                key={`${c.status} ${c.reason}`}
                label={
                  <>
                    {t.reasons[c.reason] ?? c.reason}{' '}
                    <span className="ws-body-sm ws-muted">({t.closed[c.status] ?? c.status})</span>
                  </>
                }
              >
                {c.count}
              </Line>
            ))}
          </dl>
        </>
      )}
    </Card>
  );
}

function Customers({ sales: s }: { sales: InsightsSales }) {
  const t = useT().insights;
  const { current: now, previous: before } = s.customers;
  return (
    <Card title={t.customers} data-testid="insights-customers">
      <dl className="grid grid-cols-2 gap-x-4 gap-y-6">
        {(['total', 'new', 'returning', 'repeat'] as const).map((k) => (
          <CountFigure
            key={k}
            id={`customers-${k}`}
            label={t.customer[k]}
            now={now[k]}
            before={before[k]}
          />
        ))}
      </dl>
      <p className="mt-4 ws-caption ws-muted">{t.customersHint}</p>
    </Card>
  );
}

function DeliveryView({ delivery: d }: { delivery: InsightsDelivery }) {
  const t = useT().insights;
  const { current: now, previous: before } = d;
  const accepted = rate(now.accepted, now.offers);
  const acceptedBefore = rate(before.accepted, before.offers);
  return (
    <>
      <Card data-testid="insights-figures">
        <dl className="grid gap-x-4 gap-y-6 sm:grid-cols-2 xl:grid-cols-4">
          <CountFigure
            id="deliveries"
            label={t.deliveries}
            now={now.deliveries}
            before={before.deliveries}
          />
          <CountFigure
            id="failed"
            label={t.failed}
            now={now.failed}
            before={before.failed}
            lessIsBetter
          />
          <CountFigure
            id="escalated"
            label={t.escalated}
            now={now.escalated}
            before={before.escalated}
            lessIsBetter
            hint={t.escalatedHint}
          />
          <Figure
            id="accepted"
            label={t.accepted}
            value={accepted === null ? '—' : `${accepted}%`}
            before={acceptedBefore === null ? null : `${acceptedBefore}%`}
            // Two shares side by side: a percentage of a percentage would mislead.
            percent={null}
            hint={accepted === null ? t.noOffers : t.acceptedOf(now.accepted, now.offers)}
          />
        </dl>
      </Card>
      <Times delivery={d} />
      <Couriers delivery={d} />
      <p className="max-w-3xl ws-body-sm ws-muted">{t.deliveryNote}</p>
    </>
  );
}

const PARTS = ['doorToDoor', 'search', 'storeWait', 'ride'] as const;

function Times({ delivery: d }: { delivery: InsightsDelivery }) {
  const t = useT().insights;
  const time = (seconds: number | null) =>
    seconds === null ? '—' : t.minutes(wholeMinutes(seconds));
  return (
    <Card title={t.times} data-testid="insights-times">
      <p className="-mt-2 mb-3 ws-body-sm ws-muted">{t.timesIntro}</p>
      <div className="overflow-x-auto">
        <table className="ws-table">
          <thead>
            <tr>
              <th scope="col">{t.part}</th>
              <th scope="col" className="ws-end">
                {t.half}
              </th>
              <th scope="col" className="ws-end">
                {t.nineOfTen}
              </th>
            </tr>
          </thead>
          <tbody>
            {PARTS.map((k) => (
              <tr key={k} data-testid={`time-${k}`}>
                <td className="w-full">
                  {t.parts[k]}
                  <div className="ws-caption ws-muted">{t.measured(d.current[k].count)}</div>
                </td>
                <td className="ws-end whitespace-nowrap">
                  <strong>{time(d.current[k].medianSeconds)}</strong>
                  {d.previous[k].medianSeconds !== null && (
                    <div className="ws-caption ws-muted">
                      {t.before} {time(d.previous[k].medianSeconds)}
                    </div>
                  )}
                </td>
                <td className="ws-end whitespace-nowrap">{time(d.current[k].p90Seconds)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </Card>
  );
}

function Couriers({ delivery: d }: { delivery: InsightsDelivery }) {
  const t = useT().insights;
  const { profile } = Route.useRouteContext();
  const directory =
    hasPermission(profile, 'deliveries.manage') && hasPermission(profile, 'courier_cash.read');
  // Absent, not empty, for a member of staff who may not read reviews.
  const rated = d.couriers.some((c) => c.rating !== undefined);
  return (
    <Card title={t.couriers} data-testid="insights-couriers">
      {d.couriers.length === 0 ? (
        <Empty icon="bike">{t.couriersEmpty}</Empty>
      ) : (
        <>
          {d.courierCount > d.couriers.length && (
            <p className="-mt-2 mb-3 ws-body-sm ws-muted">
              {t.couriersCut(d.couriers.length, d.courierCount)}
            </p>
          )}
          <div className="overflow-x-auto">
            <table className="ws-table">
              <thead>
                <tr>
                  <th scope="col">{t.courier}</th>
                  {[
                    t.outcome.delivered,
                    t.failed,
                    t.offers,
                    t.accepted,
                    t.declined,
                    t.unanswered,
                    t.rideHalf,
                    ...(rated ? [t.rating] : []),
                  ].map((label) => (
                    <th key={label} scope="col" className="ws-end">
                      {label}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {d.couriers.map((c) => (
                  <tr key={c.courierId}>
                    <td>
                      {directory ? (
                        <Link
                          to="/courier-directory/$courierId"
                          params={{ courierId: c.courierId }}
                          className="link"
                        >
                          <bdi>{c.displayName}</bdi>
                        </Link>
                      ) : (
                        <bdi>{c.displayName}</bdi>
                      )}
                    </td>
                    <td className="ws-end">{c.delivered}</td>
                    <td className="ws-end">{c.failed}</td>
                    <td className="ws-end">{c.offers}</td>
                    <td className="ws-end">{c.accepted}</td>
                    <td className="ws-end">{c.declined}</td>
                    <td className="ws-end">{c.unanswered}</td>
                    <td className="ws-end whitespace-nowrap">
                      {c.rideMedianSeconds === null
                        ? '—'
                        : t.minutes(wholeMinutes(c.rideMedianSeconds))}
                    </td>
                    {rated && (
                      <td className="ws-end whitespace-nowrap">
                        {c.rating ? `★ ${c.rating.average} (${c.rating.count})` : '—'}
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </>
      )}
    </Card>
  );
}
