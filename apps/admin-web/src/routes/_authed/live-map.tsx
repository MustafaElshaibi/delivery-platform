import type { MapPin, MapViewProps } from '@dp/map-web';
import { keepPreviousData, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useMemo, useState } from 'react';
import { AssignForm } from '../../components/assign-form';
import { ConsoleMap } from '../../components/console-map';
import { Alert, Badge, Button, Loading, Notice, StatusTag, TextField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import type { Messages } from '../../i18n/messages.en';
import { formatAge, formatDistance, orderRef } from '../../lib/delivery-labels';
import {
  byUrgency,
  cityAt,
  cityBounds,
  countUp,
  courierPins,
  deliveryPins,
  detailRoute,
  type MapCourier,
  type MapDelivery,
  type MapDeliveryDetail,
  matches,
  type Selection,
  selectionOf,
  storePins,
  zoneAreas,
} from '../../lib/live-map';
import { hasPermission } from '../../lib/permissions';
import { listCities, listMarkets } from '../../server/geo.functions';
import { dispatchMap, dispatchMapDelivery, dispatchMapPlaces } from '../../server/maps.functions';

/**
 * The live dispatch map (ADR-0053): couriers on duty, open deliveries, stores and zones of one
 * market. The lists show the same facts as the map, so nothing depends on seeing the map. Opening
 * a delivery is audited by the API; the polled list holds rounded customer positions only.
 */
export const Route = createFileRoute('/_authed/live-map')({
  beforeLoad: ({ context }) => {
    for (const permission of ['deliveries.manage', 'couriers.manage']) {
      if (!hasPermission(context.profile, permission)) throw redirect({ to: '/' });
    }
  },
  component: LiveMapPage,
});

const REFRESH_MS = 10_000;
const NO_COURIERS: MapCourier[] = [];
const NO_DELIVERIES: MapDelivery[] = [];

function LiveMapPage() {
  const t = useT();
  const describe = useDescribeError();
  const marketsFn = useServerFn(listMarkets);
  const markets = useQuery({ queryKey: ['admin-geo-markets'], queryFn: () => marketsFn() });
  const [chosen, setChosen] = useState('');
  if (markets.isPending) return <Loading>{t.common.loading}</Loading>;
  if (!markets.data?.ok) {
    return <Alert>{markets.data ? describe(markets.data.error) : t.liveMap.refreshFailed}</Alert>;
  }
  const active = markets.data.markets.filter((m) => m.status === 'ACTIVE');
  const list = active.length > 0 ? active : markets.data.markets;
  const marketId = chosen || list[0]?.id;
  return (
    <div className="space-y-4">
      <header className="flex flex-wrap items-end gap-4">
        <div className="min-w-0">
          <h1 className="ws-title-lg">{t.liveMap.title}</h1>
          <p className="ws-body-sm ws-muted">{t.liveMap.intro}</p>
        </div>
        {list.length > 1 && (
          <label className="ws-field ms-auto">
            <span className="ws-field__label">{t.liveMap.market}</span>
            <select
              className="ws-input"
              value={marketId}
              onChange={(e) => setChosen(e.target.value)}
            >
              {list.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name}
                </option>
              ))}
            </select>
          </label>
        )}
      </header>
      {marketId && <MarketMap key={marketId} marketId={marketId} />}
    </div>
  );
}

const LAYERS = ['showCouriers', 'showDeliveries', 'showStores', 'showZones'] as const;

function MarketMap({ marketId }: { marketId: string }) {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const queryClient = useQueryClient();
  const liveFn = useServerFn(dispatchMap);
  const placesFn = useServerFn(dispatchMapPlaces);
  const detailFn = useServerFn(dispatchMapDelivery);
  const liveKey = ['dispatch-map', marketId];
  const live = useQuery({
    queryKey: liveKey,
    queryFn: () => liveFn({ data: { marketId } }),
    // Stops while the tab is hidden (the default), so an open tab does not track anyone.
    refetchInterval: REFRESH_MS,
    placeholderData: keepPreviousData,
  });
  const places = useQuery({
    queryKey: ['dispatch-map-places', marketId],
    queryFn: () => placesFn({ data: { marketId } }),
    staleTime: 5 * 60_000,
  });
  const [layers, setLayers] = useState<Record<(typeof LAYERS)[number], boolean>>({
    showCouriers: true,
    showDeliveries: true,
    showStores: true,
    showZones: true,
  });
  const [selected, setSelected] = useState<Selection>(null);
  const [focus, setFocus] = useState<MapViewProps['focus']>(null);
  const [chosenCity, setChosenCity] = useState('');
  const [message, setMessage] = useState<string | null>(null);

  const now = live.data?.ok ? live.data.value : null;
  const couriers = now?.couriers ?? NO_COURIERS;
  const deliveries = now?.deliveries ?? NO_DELIVERIES;
  const delivery =
    selected?.type === 'delivery'
      ? deliveries.find((d) => d.deliveryId === selected.id)
      : undefined;
  const courier = couriers.find(
    (c) => c.courierId === (selected?.type === 'courier' ? selected.id : delivery?.courierId),
  );

  // Asked once when a delivery is opened, and again when its courier or status changes: each
  // answer is an audited look at an address, so it does not follow the 10-second refresh.
  const detail = useQuery({
    queryKey: [
      'dispatch-map-delivery',
      delivery?.deliveryId,
      delivery?.status,
      delivery?.courierId,
    ],
    queryFn: () => detailFn({ data: { deliveryId: delivery!.deliveryId } }),
    enabled: delivery !== undefined,
    staleTime: Infinity,
    gcTime: 0,
    refetchOnWindowFocus: false,
  });
  const exact = delivery && detail.data?.ok ? detail.data.value : null;

  const stores = places.data?.ok ? places.data.value.stores : null;
  const citiesFn = useServerFn(listCities);
  const cities = useQuery({ queryKey: ['admin-geo-cities'], queryFn: () => citiesFn() });
  const ownCities = cities.data?.ok
    ? cities.data.cities.filter((c) => c.marketId === marketId)
    : [];
  // Each city may have its own map; with one city there is nothing to choose.
  const cityId = ownCities.length === 1 ? ownCities[0]!.id : chosenCity;
  const areaRows = places.data?.ok ? places.data.value.areas : null;
  const zones = useMemo(() => (areaRows ? zoneAreas(areaRows) : []), [areaRows]);
  const boxes = useMemo(() => cityBounds(areaRows ?? []), [areaRows]);
  const pins = useMemo<MapPin[]>(
    () => [
      ...(layers.showStores && stores ? storePins(stores) : []),
      ...(layers.showDeliveries ? deliveryPins(deliveries, selected, exact) : []),
      ...(layers.showCouriers ? courierPins(couriers, selected) : []),
    ],
    [layers, stores, deliveries, couriers, selected, exact],
  );
  const route = useMemo(() => detailRoute(exact, courier), [exact, courier]);

  const open = (next: Selection) => {
    setMessage(null);
    setSelected(next);
    if (!next) return;
    const at =
      next.type === 'courier'
        ? couriers.find((c) => c.courierId === next.id)?.position
        : deliveries.find((d) => d.deliveryId === next.id)?.dropoffArea;
    if (!at) return;
    const place: [number, number] = [at.lng, at.lat];
    setFocus({ at: place });
    const city = cityAt(boxes, place);
    if (chosenCity && city) setChosenCity(city);
  };

  const counts = countUp(couriers, deliveries);
  const failed = live.isError || (live.data !== undefined && !live.data.ok);
  return (
    <>
      <dl className="flex flex-wrap gap-2" data-testid="live-counts">
        {(Object.keys(counts) as (keyof typeof counts)[]).map((key) => (
          <div
            key={key}
            className={`flex items-baseline gap-2 rounded-control px-3 py-2 ${
              key === 'ESCALATED' && counts[key] > 0
                ? 'bg-danger-soft text-danger'
                : 'bg-surface-sunken'
            }`}
            data-count={key}
          >
            <dd className="ws-title ws-num order-first">{counts[key]}</dd>
            <dt className="ws-body-sm">{t.liveMap.counts[key]}</dt>
          </div>
        ))}
      </dl>
      {failed && (
        <Alert>
          {live.data && !live.data.ok ? describe(live.data.error) : t.liveMap.refreshFailed}
        </Alert>
      )}
      {places.data && !places.data.ok && <Alert>{describe(places.data.error)}</Alert>}
      {now?.truncated && <p className="ws-body-sm text-warning">{t.liveMap.truncated}</p>}
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_24rem]">
        <div className="space-y-2">
          <ConsoleMap
            marketId={marketId}
            cityId={cityId || undefined}
            label={t.liveMap.mapLabel}
            className="h-[60vh]! lg:h-[calc(100dvh-19rem)]! lg:min-h-96"
            areas={layers.showZones ? zones : []}
            pins={pins}
            route={route}
            focus={focus}
            fitKey={cityId}
            onPin={(id) => {
              const next = selectionOf(id);
              if (next) open(next);
            }}
          />
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
            {ownCities.length > 1 && (
              <label className="flex items-center gap-2 ws-body-sm">
                {t.liveMap.city}
                <select
                  className="ws-input w-auto"
                  value={chosenCity}
                  onChange={(e) => {
                    setChosenCity(e.target.value);
                    const bounds = boxes.get(e.target.value);
                    setFocus(bounds ? { bounds } : null);
                  }}
                >
                  <option value="">{t.liveMap.allCities}</option>
                  {ownCities.map((c) => (
                    <option key={c.id} value={c.id}>
                      {locale === 'ar' ? c.nameAr : c.nameEn}
                    </option>
                  ))}
                </select>
              </label>
            )}
            <fieldset className="flex flex-wrap items-center gap-x-4">
              <legend className="sr-only">{t.liveMap.show}</legend>
              {LAYERS.map((layer) => (
                <label key={layer} className="ws-choice">
                  <input
                    type="checkbox"
                    checked={layers[layer]}
                    onChange={(e) => setLayers({ ...layers, [layer]: e.target.checked })}
                  />
                  {t.liveMap[layer]}
                </label>
              ))}
            </fieldset>
            {now && (
              <span className="ws-caption ws-muted ms-auto" data-testid="live-updated">
                {t.liveMap.updated(
                  new Date(now.asOf).toLocaleTimeString(intlLocale(locale), {
                    timeStyle: 'medium',
                  }),
                )}
              </span>
            )}
          </div>
        </div>
        <section className="ws-card min-w-0 lg:max-h-[calc(100dvh-16rem)] lg:overflow-y-auto">
          {message && <Notice className="mb-3">{message}</Notice>}
          {live.isPending && <Loading>{t.common.loading}</Loading>}
          {now && !selected && <Lists couriers={couriers} deliveries={deliveries} onOpen={open} />}
          {now && selected && (
            <div className="space-y-4">
              <Button variant="quiet" size="sm" className="-ms-3" onClick={() => open(null)}>
                {t.liveMap.back}
              </Button>
              {delivery && (
                <DeliveryPanel
                  delivery={delivery}
                  courier={courier}
                  detail={exact}
                  loading={detail.isPending}
                  onCourier={() =>
                    delivery.courierId && open({ type: 'courier', id: delivery.courierId })
                  }
                />
              )}
              {detail.data && !detail.data.ok && <Alert>{describe(detail.data.error)}</Alert>}
              {delivery?.status === 'SEARCHING' && (
                <AssignForm
                  key={delivery.deliveryId}
                  delivery={delivery}
                  onAssigned={async (text) => {
                    setMessage(text);
                    await queryClient.invalidateQueries({ queryKey: liveKey });
                  }}
                />
              )}
              {selected.type === 'courier' && courier && (
                <CourierPanel
                  courier={courier}
                  delivery={deliveries.find((d) => d.deliveryId === courier.deliveryId)}
                  onDelivery={(id) => open({ type: 'delivery', id })}
                />
              )}
              {!delivery && !courier && (
                <p className="ws-muted">
                  {selected.type === 'courier' ? t.liveMap.noCouriers : t.liveMap.noDeliveries}
                </p>
              )}
            </div>
          )}
        </section>
      </div>
    </>
  );
}

function Lists({
  couriers,
  deliveries,
  onOpen,
}: {
  couriers: MapCourier[];
  deliveries: MapDelivery[];
  onOpen: (next: Selection) => void;
}) {
  const t = useT();
  const [tab, setTab] = useState<'deliveries' | 'couriers'>('deliveries');
  const [search, setSearch] = useState('');
  const names = new Map(couriers.map((c) => [c.courierId, c.displayName || t.liveMap.unnamed]));
  const foundDeliveries = [...deliveries]
    .sort(byUrgency)
    .filter((d) => matches(search, d.orderNumber, d.storeName, names.get(d.courierId ?? '') ?? ''));
  const foundCouriers = couriers.filter((c) => matches(search, c.displayName));
  const [found, all] =
    tab === 'deliveries'
      ? [foundDeliveries.length, deliveries.length]
      : [foundCouriers.length, couriers.length];
  return (
    <div className="space-y-3">
      <div role="group" aria-label={t.liveMap.tabs} className="flex gap-2">
        {(['deliveries', 'couriers'] as const).map((name) => (
          <Button
            key={name}
            size="sm"
            variant={tab === name ? 'soft' : 'quiet'}
            aria-pressed={tab === name}
            onClick={() => setTab(name)}
          >
            {name === 'deliveries' ? t.liveMap.showDeliveries : t.liveMap.showCouriers} (
            {name === 'deliveries' ? deliveries.length : couriers.length})
          </Button>
        ))}
      </div>
      <TextField
        label={t.liveMap.search}
        type="search"
        value={search}
        onChange={(e) => setSearch(e.target.value)}
      />
      {found === 0 && (
        <p className="ws-body-sm ws-muted">
          {all > 0
            ? t.liveMap.noMatch
            : tab === 'deliveries'
              ? t.liveMap.noDeliveries
              : t.liveMap.noCouriers}
        </p>
      )}
      <ul className="divide-y divide-border">
        {tab === 'deliveries' &&
          foundDeliveries.map((d) => (
            <Row
              key={d.deliveryId}
              testId={`live-delivery-${d.orderNumber}`}
              onClick={() => onOpen({ type: 'delivery', id: d.deliveryId })}
              title={
                <>
                  <bdi className="ws-num">{orderRef(d.orderNumber)}</bdi>
                  {d.escalated ? (
                    <Badge tone="bad">{t.liveMap.escalated}</Badge>
                  ) : (
                    <StatusTag status={d.status}>
                      {t.orders.deliveryStatus[d.status] ?? d.status}
                    </StatusTag>
                  )}
                </>
              }
            >
              <bdi>{d.storeName}</bdi> ·{' '}
              <bdi>{d.courierId ? names.get(d.courierId) : t.liveMap.unassigned}</bdi>
            </Row>
          ))}
        {tab === 'couriers' &&
          foundCouriers.map((c) => (
            <Row
              key={c.courierId}
              testId={`live-courier-${c.courierId}`}
              onClick={() => onOpen({ type: 'courier', id: c.courierId })}
              title={
                <>
                  <bdi>{c.displayName || t.liveMap.unnamed}</bdi>
                  <CourierBadge courier={c} />
                </>
              }
            >
              {t.vehicle[c.vehicleType]} · {positionText(t, c)}
            </Row>
          ))}
      </ul>
    </div>
  );
}

function Row({
  title,
  testId,
  onClick,
  children,
}: {
  title: ReactNode;
  testId: string;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <li>
      <button
        type="button"
        data-testid={testId}
        className="w-full cursor-pointer rounded-sm px-2 py-3 text-start hover:bg-surface-sunken"
        onClick={onClick}
      >
        <span className="flex flex-wrap items-center gap-2 font-medium">{title}</span>
        <span className="ws-body-sm ws-muted block">{children}</span>
      </button>
    </li>
  );
}

const positionText = (t: Messages, c: MapCourier): string =>
  c.position
    ? t.liveMap.position(formatAge(t, String(c.position.recordedAt)))
    : t.liveMap.noPosition;

function CourierBadge({ courier }: { courier: MapCourier }) {
  const t = useT();
  const tone = courier.state === 'FREE' ? 'good' : courier.state === 'OFFERED' ? 'warn' : 'info';
  return (
    <>
      <Badge tone={tone}>{t.liveMap.courierState[courier.state] ?? courier.state}</Badge>
      {courier.stale && courier.position && <Badge>{t.liveMap.stale}</Badge>}
    </>
  );
}

function CourierPanel({
  courier,
  delivery,
  onDelivery,
}: {
  courier: MapCourier;
  delivery: MapDelivery | undefined;
  onDelivery: (id: string) => void;
}) {
  const t = useT();
  return (
    <div className="space-y-3" data-testid="live-courier-panel">
      <h2 className="ws-title flex flex-wrap items-center gap-2">
        <bdi>{courier.displayName || t.liveMap.unnamed}</bdi>
        <CourierBadge courier={courier} />
      </h2>
      <p className="ws-body-sm ws-muted">
        {t.vehicle[courier.vehicleType]}
        {courier.kind === 'MERCHANT' && ` · ${t.liveMap.merchantCourier}`} ·{' '}
        {positionText(t, courier)}
      </p>
      {delivery && (
        <Button variant="ghost" size="sm" onClick={() => onDelivery(delivery.deliveryId)}>
          {t.liveMap.openCourier}: <bdi>{orderRef(delivery.orderNumber)}</bdi>
        </Button>
      )}
    </div>
  );
}

function DeliveryPanel({
  delivery,
  courier,
  detail,
  loading,
  onCourier,
}: {
  delivery: MapDelivery;
  courier: MapCourier | undefined;
  detail: MapDeliveryDetail | null;
  loading: boolean;
  onCourier: () => void;
}) {
  const t = useT();
  const goods = delivery.status === 'PICKED_UP' || delivery.status === 'EN_ROUTE';
  const route = detail?.route;
  return (
    <div className="space-y-3" data-testid="live-delivery-panel">
      <h2 className="ws-title flex flex-wrap items-center gap-2">
        <bdi className="ws-num">{orderRef(delivery.orderNumber)}</bdi>
        <StatusTag status={delivery.status}>
          {t.orders.deliveryStatus[delivery.status] ?? delivery.status}
        </StatusTag>
      </h2>
      <dl className="ws-body-sm grid grid-cols-[auto_minmax(0,1fr)] gap-x-4 gap-y-1">
        <dt className="ws-muted">{t.liveMap.store}</dt>
        <dd>
          <bdi>{delivery.storeName}</bdi>
        </dd>
        <dt className="ws-muted">{t.liveMap.courier}</dt>
        <dd>
          {delivery.courierId ? (
            <button type="button" className="link" onClick={onCourier}>
              <bdi>{courier?.displayName || t.liveMap.unnamed}</bdi>
            </button>
          ) : (
            <>
              {t.liveMap.unassigned}
              {delivery.searchingSince &&
                ` · ${t.liveMap.waitingSince(formatAge(t, String(delivery.searchingSince)))}`}
            </>
          )}
        </dd>
      </dl>
      {route && (
        <div className="rounded-control bg-surface-sunken p-3" data-testid="live-route">
          <p className="ws-label">
            {t.liveMap.route}{' '}
            {delivery.courierId && !goods ? t.liveMap.toStore : t.liveMap.toCustomer}
          </p>
          <p className="ws-title ws-num">
            {route.durationSeconds !== null &&
              `${t.liveMap.about(t.time.minutes(Math.max(1, Math.round(route.durationSeconds / 60))))} · `}
            {formatDistance(t, route.distanceMeters)}
          </p>
          <p className="ws-caption ws-muted">
            {t.liveMap.estimate} <bdi>{route.attribution}</bdi>
          </p>
        </div>
      )}
      {!loading && detail && !route && (
        <p className="ws-body-sm ws-muted" data-testid="live-no-route">
          {t.liveMap.noRoute}
        </p>
      )}
      <p className="ws-caption ws-muted">{t.liveMap.audited}</p>
      <Link to="/orders/$orderId" params={{ orderId: delivery.orderId }} className="link">
        {t.liveMap.openOrder}
      </Link>
    </div>
  );
}
