import { keepPreviousData, useQuery } from '@tanstack/react-query';
import { createFileRoute, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useState } from 'react';
import { CityField, StoreField } from '../../components/choices';
import { MarketSelect, useMarketChoice } from '../../components/finance';
import { DeliveryInsights } from '../../components/insights-delivery';
import { SalesInsights } from '../../components/insights-sales';
import { ReportButton } from '../../components/report';
import { Alert, Card, Loading, PageHead, TextField } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import {
  askOf,
  INSIGHTS_PERIODS,
  type InsightsAsk,
  type InsightsSearch,
  insightsSearch,
} from '../../lib/insights';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import type { Result } from '../../server/call';
import { insightsDelivery, insightsSales } from '../../server/insights.functions';

/**
 * How a market sells and delivers (T-WEB-020). Read only, every figure from the API; the choices
 * are in the address, so a view can be shared and Back works.
 */
export const Route = createFileRoute('/_authed/insights')({
  validateSearch: insightsSearch,
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'insights.read')) throw redirect({ to: '/' });
  },
  component: InsightsPage,
});

/** One of the two answers: the last figures stay, dimmed, until the next ones arrive. */
function useInsights<T>(
  name: string,
  ask: InsightsAsk | null,
  read: (ask: InsightsAsk) => Promise<Result<T>>,
) {
  return useQuery({
    queryKey: ['insights', name, ask],
    queryFn: () => read(ask!),
    enabled: ask !== null,
    // The day goes on while the page is open.
    staleTime: 60_000,
    placeholderData: keepPreviousData,
  });
}

function InsightsPage() {
  const t = useT();
  const words = t.insights;
  const search = Route.useSearch();
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate({ from: Route.fullPath });
  const salesFn = useServerFn(insightsSales);
  const deliveryFn = useServerFn(insightsDelivery);
  const { marketId } = useMarketChoice(search.marketId);
  const ask = marketId ? askOf(search, marketId) : null;
  const sales = useInsights('sales', ask, (data) => salesFn({ data }));
  const delivery = useInsights('delivery', ask, (data) => deliveryFn({ data }));
  // Relative to the address of that moment, so a quick second choice does not undo the first.
  const set = (change: Partial<InsightsSearch>) =>
    void navigate({ search: (now) => ({ ...now, ...change }), replace: true });
  const shown = sales.data?.ok ? sales.data.value : null;

  return (
    <div className="space-y-6">
      <PageHead
        title={words.title}
        intro={words.intro}
        actions={
          ask && (
            <ReportButton
              question={{ report: 'insights', ...ask }}
              canDesign={hasPermission(profile, 'branding.manage')}
            />
          )
        }
      />
      <Card data-testid="insights-filters">
        <div className="grid gap-4 md:grid-cols-3">
          <MarketSelect
            value={marketId}
            onChange={(id) => set({ marketId: id, cityId: undefined, storeId: undefined })}
          />
          <CityField
            marketId={marketId}
            value={search.cityId}
            // A store is in one city, so the two never narrow the page together.
            onChange={(cityId) => set({ cityId, storeId: undefined })}
            empty={words.allCities}
            disabled={!marketId}
          />
          <StoreField
            marketId={marketId}
            value={search.storeId}
            onChange={(storeId) => set({ storeId, cityId: undefined })}
            empty={words.allStores}
            disabled={!marketId}
          />
        </div>
        <Period search={search} set={set} covered={shown} />
      </Card>
      {!marketId && <p className="ws-muted">{words.pickMarket}</p>}
      {marketId && (
        <>
          <Section title={words.salesSection} query={sales}>
            {(value) => (
              <SalesInsights
                sales={value}
                onStore={(storeId) => set({ storeId, cityId: undefined })}
              />
            )}
          </Section>
          <Section title={words.deliverySection} query={delivery}>
            {(value) => <DeliveryInsights delivery={value} />}
          </Section>
          <p className="max-w-3xl ws-body-sm ws-muted">{words.note}</p>
        </>
      )}
    </div>
  );
}

function Period({
  search,
  set,
  covered,
}: {
  search: InsightsSearch;
  set: (change: Partial<InsightsSearch>) => void;
  /** The days the figures on the page cover, on the market's clock. */
  covered: { from: string; to: string; timezone: string } | null;
}) {
  const t = useT().insights;
  const hydrated = useHydrated();
  const dated = Boolean(search.from && search.to);
  const days = dated ? null : (search.days ?? 30);
  return (
    <div className="mt-4 space-y-4">
      <div className="ws-segments max-w-xl" role="group" aria-label={t.period}>
        {INSIGHTS_PERIODS.map((p) => (
          <button
            key={p}
            type="button"
            aria-pressed={p === days}
            disabled={!hydrated}
            onClick={() => set({ days: p, from: undefined, to: undefined })}
          >
            {t.periods[p]}
          </button>
        ))}
        <button
          type="button"
          aria-pressed={dated}
          disabled={!hydrated || (!dated && !covered)}
          // Starts from the days on the page: the server knows which day it is there.
          onClick={() => covered && set({ days: undefined, from: covered.from, to: covered.to })}
        >
          {t.custom}
        </button>
      </div>
      {dated && (
        <div className="grid max-w-xl gap-4 sm:grid-cols-2">
          <DateField label={t.from} value={search.from!} onChange={(from) => set({ from })} />
          <DateField label={t.to} value={search.to!} onChange={(to) => set({ to })} />
        </div>
      )}
      {covered && (
        <p className="ws-caption ws-muted" data-testid="insights-covered">
          {t.covers(covered.from, covered.to)} · {t.clock} <bdi>{covered.timezone}</bdi>
        </p>
      )}
    </div>
  );
}

/** Keeps what is being typed: a year half written ("0202") is not asked for yet. */
function DateField({
  label,
  value,
  onChange,
}: {
  label: string;
  value: string;
  onChange: (day: string) => void;
}) {
  const [typed, setTyped] = useState<string | null>(null);
  return (
    <TextField
      label={label}
      type="date"
      value={typed ?? value}
      onChange={(e) => {
        setTyped(e.target.value);
        if (e.target.value >= '2000') onChange(e.target.value);
      }}
      onBlur={() => setTyped(null)}
    />
  );
}

function Section<T>({
  title,
  query,
  children,
}: {
  title: string;
  query: ReturnType<typeof useInsights<T>>;
  children: (value: T) => ReactNode;
}) {
  const t = useT();
  const describe = useDescribeError();
  const old = query.isPlaceholderData;
  return (
    <section className="space-y-6">
      <h2 className="ws-title-lg">{title}</h2>
      {query.isPending ? (
        <Loading>{t.common.loading}</Loading>
      ) : query.isError ? (
        <Alert>{t.insights.loadFailed}</Alert>
      ) : !query.data.ok ? (
        <Alert>{describe(query.data.error)}</Alert>
      ) : (
        <div className={`space-y-6 ${old ? 'opacity-60' : ''}`} aria-busy={old}>
          {children(query.data.value)}
        </div>
      )}
    </section>
  );
}
