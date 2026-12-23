import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Action,
  LimitsMissing,
  selectClass,
  STATUSES,
  useLimits,
  useMarkets,
  useTerms,
} from '../../components/promotions';
import { Alert, Button, Card } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { actOnStoreOffer, listStoreOffers } from '../../server/promotions.functions';

/** Stores' own offers as staff see them (ADR-0048): they can only stop one. */
export const Route = createFileRoute('/_authed/store-offers')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'promotions.read')) throw redirect({ to: '/' });
  },
  component: StoreOffersPage,
});

type Status = (typeof STATUSES)[number];
type Stop = 'pause' | 'release' | 'end';

function StoreOffersPage() {
  const t = useT();
  const describe = useDescribeError();
  const { profile } = Route.useRouteContext();
  const queryClient = useQueryClient();
  const markets = useMarkets(profile);
  const listFn = useServerFn(listStoreOffers);
  const actFn = useServerFn(actOnStoreOffer);
  const terms = useTerms();
  const [marketId, setMarketId] = useState('');
  const [status, setStatus] = useState<Status | ''>('');
  const [store, setStore] = useState<{ id: string; name: string } | null>(null);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const [round, setRound] = useState(0);
  const limits = useLimits(marketId || undefined);
  const offers = useInfiniteQuery({
    queryKey: ['admin-store-offers', marketId, status, store?.id],
    initialPageParam: undefined as string | undefined,
    queryFn: async ({ pageParam }) => {
      const r = await listFn({
        data: {
          ...(marketId ? { marketId } : {}),
          ...(status ? { status } : {}),
          ...(store ? { storeId: store.id } : {}),
          ...(pageParam ? { cursor: pageParam } : {}),
        },
      });
      if (!r.ok) throw new Error(describe(r.error));
      return r.value;
    },
    getNextPageParam: (last) => last.nextCursor ?? undefined,
    retry: false,
  });
  const act = useMutation({
    mutationFn: (data: {
      offerId: string;
      action: Stop;
      expectedVersion: number;
      reason: string;
    }) => actFn({ data }),
    onSuccess: async (result) => {
      setMessage(
        result.ok
          ? { ok: true, text: t.promotions.done }
          : {
              ok: false,
              text:
                result.error.code === 'VERSION_CONFLICT'
                  ? t.promotions.changed
                  : describe(result.error),
            },
      );
      if (result.ok) setRound((n) => n + 1);
      await queryClient.invalidateQueries({ queryKey: ['admin-store-offers'] });
    },
  });
  const items = offers.data?.pages.flatMap((p) => p.items) ?? [];
  const manages = hasPermission(profile, 'promotions.manage');

  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.promotions.offersTitle}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.promotions.offersIntro}</p>
      <div className="flex flex-wrap items-end gap-4">
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t.promotions.market}</span>
          <select
            className={selectClass}
            value={marketId}
            onChange={(e) => setMarketId(e.target.value)}
          >
            <option value="">{t.promotions.allMarkets}</option>
            {markets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.label}
              </option>
            ))}
          </select>
        </label>
        <label className="text-sm">
          <span className="mb-1 block font-medium">{t.promotions.statusFilter}</span>
          <select
            className={selectClass}
            value={status}
            onChange={(e) => setStatus(e.target.value as Status | '')}
          >
            <option value="">{t.promotions.anyStatus}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t.promotions.status[s]}
              </option>
            ))}
          </select>
        </label>
        {store && (
          <Button variant="ghost" onClick={() => setStore(null)}>
            {t.promotions.store}: {store.name} ✕
          </Button>
        )}
      </div>
      {marketId && limits && !(limits.value?.maxOfferRateBps && limits.value.maxOfferDays) && (
        <LimitsMissing marketId={marketId} text={t.promotions.offerLimitsMissing} />
      )}
      {message &&
        (message.ok ? (
          <p role="status" className="text-sm text-green-700">
            {message.text}
          </p>
        ) : (
          <Alert>{message.text}</Alert>
        ))}
      <Card>
        {offers.isPending && <p className="text-sm text-slate-500">{t.common.loading}</p>}
        {offers.isError && <Alert>{offers.error.message || t.promotions.failed}</Alert>}
        {offers.data && items.length === 0 && (
          <p className="text-sm text-slate-500">{t.promotions.none}</p>
        )}
        <ul className="divide-y divide-slate-100">
          {items.map((o) => {
            const market = markets.find((m) => m.id === o.marketId);
            const words = terms(o, market);
            const stops: Stop[] = [
              o.status === 'ACTIVE' || (o.status === 'PAUSED' && !o.pausedByStaff)
                ? ('pause' as const)
                : null,
              o.pausedByStaff ? ('release' as const) : null,
              o.status !== 'ENDED' ? ('end' as const) : null,
            ].filter((s): s is Stop => s !== null);
            return (
              <li key={o.id} className="space-y-2 py-4 text-sm" data-testid="store-offer">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className="font-semibold underline"
                    onClick={() => setStore({ id: o.storeId!, name: o.storeName ?? o.storeId! })}
                  >
                    <bdi>{o.storeName ?? o.storeId}</bdi>
                  </button>
                  <bdi>{o.name}</bdi>
                  <span className="rounded bg-slate-100 px-2 py-0.5 text-xs" data-testid="status">
                    {t.promotions.status[o.status] ?? o.status}
                  </span>
                  {o.pausedByStaff && (
                    <span className="rounded bg-amber-100 px-2 py-0.5 text-xs">
                      {t.promotions.pausedByStaff}
                    </span>
                  )}
                </div>
                <p>
                  {[words.discount, ...words.conditions].join(' · ')} · <bdi>{words.period}</bdi>
                  <span className="text-slate-500"> ({market?.timeZone ?? 'UTC'})</span>
                </p>
                <p className="text-slate-600">
                  {t.promotions.spent}: <bdi>{words.money(o.spentMinor)}</bdi> ·{' '}
                  {t.promotions.reserved}: <bdi>{words.money(o.reservedMinor)}</bdi> ·{' '}
                  {t.promotions.budget}:{' '}
                  <bdi>{o.budgetMinor ? words.money(o.budgetMinor) : t.promotions.noBudget}</bdi>
                </p>
                {manages && (
                  <div className="flex flex-wrap gap-2" key={round}>
                    {stops.map((stop) => (
                      <Action
                        key={stop}
                        id={stop}
                        label={t.promotions.actions[stop]}
                        help={t.promotions.help[stop === 'pause' ? 'pauseOffer' : stop]}
                        danger={stop === 'end'}
                        busy={act.isPending}
                        onConfirm={({ reason }) =>
                          act.mutate({
                            offerId: o.id,
                            action: stop,
                            reason,
                            expectedVersion: o.version,
                          })
                        }
                      />
                    ))}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
        {offers.hasNextPage && (
          <Button
            variant="ghost"
            disabled={offers.isFetchingNextPage}
            onClick={() => void offers.fetchNextPage()}
          >
            {t.promotions.loadMore}
          </Button>
        )}
      </Card>
    </div>
  );
}
