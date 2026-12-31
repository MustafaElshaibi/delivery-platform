import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import {
  Action,
  LimitsMissing,
  STATUSES,
  useLimits,
  useMarkets,
  useTerms,
} from '../../components/promotions';
import {
  Alert,
  Badge,
  Button,
  Card,
  Loading,
  Notice,
  PageHead,
  SelectField,
  StatusTag,
} from '../../components/ui';
import { StoreField } from '../../components/choices';
import { useDescribeError, useT } from '../../i18n/i18n';
import { said, SaidError } from '../../lib/outcome';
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
      if (!r.ok) throw new SaidError(describe(r.error));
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
      <PageHead title={t.promotions.offersTitle} />
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.promotions.offersIntro}</p>
      <div className="flex flex-wrap items-end gap-4">
        <SelectField
          label={t.promotions.market}
          value={marketId}
          onChange={(e) => setMarketId(e.target.value)}
        >
          <option value="">{t.promotions.allMarkets}</option>
          {markets.map((m) => (
            <option key={m.id} value={m.id}>
              {m.label}
            </option>
          ))}
        </SelectField>
        <SelectField
          label={t.promotions.statusFilter}
          value={status}
          onChange={(e) => setStatus(e.target.value as Status | '')}
        >
          <option value="">{t.promotions.anyStatus}</option>
          {STATUSES.map((s) => (
            <option key={s} value={s}>
              {t.promotions.status[s]}
            </option>
          ))}
        </SelectField>
        <StoreField
          marketId={marketId || undefined}
          empty={t.choices.all}
          data-testid="offer-store"
          value={store?.id}
          onChange={(id, option) => setStore(id ? { id, name: option?.name ?? id } : null)}
        />
      </div>
      {marketId && limits && !(limits.value?.maxOfferRateBps && limits.value.maxOfferDays) && (
        <LimitsMissing marketId={marketId} text={t.promotions.offerLimitsMissing} />
      )}
      {message && (message.ok ? <Notice>{message.text}</Notice> : <Alert>{message.text}</Alert>)}
      <Card>
        {offers.isPending && <Loading>{t.common.loading}</Loading>}
        {offers.isError && <Alert>{said(offers.error, t.promotions.failed)}</Alert>}
        {offers.data && items.length === 0 && (
          <p className="ws-body-sm text-text-muted">{t.promotions.none}</p>
        )}
        <ul className="divide-y divide-border">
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
              <li key={o.id} className="space-y-2 py-4 ws-body-sm" data-testid="store-offer">
                <div className="flex flex-wrap items-center gap-3">
                  <button
                    type="button"
                    className="font-semibold link"
                    onClick={() => setStore({ id: o.storeId!, name: o.storeName ?? o.storeId! })}
                  >
                    <bdi>{o.storeName ?? o.storeId}</bdi>
                  </button>
                  <bdi>{o.name}</bdi>
                  <span data-testid="status">
                    <StatusTag status={o.status}>
                      {t.promotions.status[o.status] ?? o.status}
                    </StatusTag>
                  </span>
                  {o.pausedByStaff && <Badge tone="warn">{t.promotions.pausedByStaff}</Badge>}
                </div>
                <p>
                  {[words.discount, ...words.conditions].join(' · ')} · <bdi>{words.period}</bdi>
                  <span className="text-text-muted"> ({market?.timeZone ?? 'UTC'})</span>
                </p>
                <p className="text-text-muted">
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
