import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useEffect, useState } from 'react';
import { Dialog } from '../../components/dialog';
import { Icon } from '../../components/icon';
import {
  Alert,
  Badge,
  Button,
  Card,
  CheckField,
  Loading,
  SelectField,
  type Tone,
} from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import type { Messages } from '../../i18n/messages.en';
import { useAppName } from '../../lib/branding';
import {
  orderKey,
  ordersKey,
  type StoreView,
  toStartKey,
  useBranch,
  waitingKey,
} from '../../lib/branch';
import {
  byWindow,
  type DeliveryWindow,
  isUpcoming,
  mayStart,
  onStoreClock,
  timeLeft,
  windowText,
} from '../../lib/later';
import { formatMoney } from '../../lib/money';
import { playChime, setSoundEnabled, soundEnabled, useSoundEnabled } from '../../lib/chime';
import { type LiveStatus, useLive } from '../../lib/live';
import { useHydrated } from '../../lib/use-hydrated';
import { arrivalText } from '../../lib/arrival';
import { formatInZone } from '../../lib/zoned-time';
import { orderRef } from '../../lib/order-ref';
import {
  confirmReturn,
  getOrder,
  listOrders,
  markItemsUnavailable,
  orderAction,
  REJECT_REASONS,
} from '../../server/orders.functions';

/**
 * The branch order board (T-WEB-002). Live (T-RT-001/002): a new order or a status change
 * refreshes the board at once, and a new order plays a chime. Events only say that something
 * changed; the board always refetches over the API. Polling stays as the safety net: every 10 s
 * while live, every 5 s otherwise.
 * Every action sends the status the screen showed, so a stale screen gets a clear 409 instead of
 * acting on a newer state; the API enforces capabilities, transitions and the acceptance deadline.
 * Once accepted, each card shows where the platform courier is (T-WEB-014); after a failed delivery
 * the branch confirms here when the goods are back (D-009).
 */
export const Route = createFileRoute('/_authed/stores/$storeId/orders')({
  // `order` opens that order's panel: the way in from an alert.
  validateSearch: (search: Record<string, unknown>): { order?: string } =>
    typeof search.order === 'string' ? { order: search.order } : {},
  component: OrdersPage,
});

type Order = components['schemas']['MerchantOrderDto'];
type OrderDetail = components['schemas']['MerchantOrderDetailDto'];
type Currency = StoreView['currency'];
type Action = 'accept' | 'start-preparing' | 'ready';

const REFRESH_MS = 5000;
/** While live, polling only guards against a missed event. */
const LIVE_REFRESH_MS = 10_000;

/** Picked up (or failed after pickup): the order is still READY but has left the branch. */
const withCourier = (o: Order) =>
  o.status === 'READY' && ['PICKED_UP', 'EN_ROUTE', 'FAILED'].includes(o.deliveryStatus ?? '');

const COLUMNS: { key: string; holds: (o: Order) => boolean }[] = [
  { key: 'PLACED', holds: (o) => o.status === 'PLACED' },
  { key: 'ACCEPTED', holds: (o) => o.status === 'ACCEPTED' },
  { key: 'PREPARING', holds: (o) => o.status === 'PREPARING' },
  { key: 'READY', holds: (o) => o.status === 'READY' && !withCourier(o) },
  { key: 'WITH_COURIER', holds: withCourier },
];

/** How each courier state looks on the board (no delivery before acceptance). */
const DELIVERY_TONE: Record<string, Tone> = {
  PENDING: 'slate',
  SEARCHING: 'amber',
  ASSIGNED: 'green',
  AT_STORE: 'green',
  PICKED_UP: 'slate',
  EN_ROUTE: 'slate',
  DELIVERED: 'green',
  FAILED: 'red',
  RETURNED: 'slate',
  CANCELLED: 'slate',
};

function DeliveryBadge({ order }: { order: Order }) {
  const t = useT();
  const status = order.deliveryStatus;
  const text = status ? t.orders.delivery[status] : undefined;
  if (!status || !text) return null;
  // A later order's courier search starts near its window: "soon" would mislead.
  if (status === 'PENDING' && order.deliveryWindow) return null;
  return (
    <Badge tone={DELIVERY_TONE[status] ?? 'slate'}>
      <span data-testid="delivery-status" data-status={status}>
        {text}
      </span>
    </Badge>
  );
}

const NEXT: Record<string, Action | undefined> = {
  PLACED: 'accept',
  ACCEPTED: 'start-preparing',
  PREPARING: 'ready',
};

const statusText = (t: Messages, status: string) => t.orders.status[status] ?? status;

/** A clock that ticks every second (only after hydration, so SSR and client agree). */
function useNow(): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  return now;
}

/** An amount, isolated so it reads left to right inside Arabic text. */
function Money({ minor, currency }: { minor: string; currency: Currency }) {
  return <bdi dir="ltr">{formatMoney(minor, currency)}</bdi>;
}

function OrdersPage() {
  const t = useT();
  const appTitle = useAppName();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const listFn = useServerFn(listOrders);
  const queryClient = useQueryClient();
  const sound = useSoundEnabled();
  const live = useLive((event, payload) => {
    if (event === 'notification.created') return;
    const p = (payload ?? {}) as { storeId?: unknown; orderId?: unknown };
    // Status events also come for the member's other branches: refresh only this board's data.
    void queryClient.invalidateQueries({ queryKey: ordersKey(storeId) });
    if (typeof p.orderId === 'string') {
      void queryClient.invalidateQueries({ queryKey: orderKey(p.orderId) });
    }
    if (event === 'order.created' && p.storeId === storeId && soundEnabled()) playChime();
  });
  const orders = useQuery({
    queryKey: ordersKey(storeId),
    queryFn: () => listFn({ data: { storeId } }),
    refetchInterval: live === 'live' ? LIVE_REFRESH_MS : REFRESH_MS,
  });
  const [selected, setSelected] = useState<string | null>(null);
  const linked = Route.useSearch().order;
  const navigate = Route.useNavigate();
  useEffect(() => {
    if (!linked) return;
    setSelected(linked);
    void navigate({ search: {}, replace: true });
  }, [linked, navigate]);
  const now = useNow();

  const list = orders.data?.ok ? orders.data.value : [];
  // By the web server's clock, not this device's.
  const serverNow = now + (orders.data ? orders.data.serverNow - orders.dataUpdatedAt : 0);
  const upcoming = list.filter((o) => isUpcoming(o, serverNow)).sort(byWindow);
  const newCount = list.filter((o) => o.status === 'PLACED').length;
  useEffect(() => {
    const base = appTitle;
    document.title = newCount > 0 ? t.orders.tabTitle(newCount, base) : base;
    return () => {
      document.title = base;
    };
  }, [newCount, t, appTitle]);

  if (!store.data?.ok) return null;
  if (!can('orders.handle')) return <Alert>{t.orders.noHandling}</Alert>;
  if (orders.isPending) return <Loading>{t.orders.loading}</Loading>;
  if (orders.isError) return <Alert>{t.orders.loadFailed}</Alert>;
  if (!orders.data.ok) return <Alert>{describe(orders.data.error)}</Alert>;

  const s = store.data.value;
  const fetchedAt = orders.dataUpdatedAt;
  const finished = list.filter((o) => !COLUMNS.some((c) => c.holds(o))).slice(0, 10);
  const onBoard = list.filter((o) => !isUpcoming(o, serverNow));

  return (
    <div className="space-y-5" data-wide>
      <div className="flex flex-wrap items-center justify-between gap-x-6 gap-y-2">
        <p
          className={newCount === 0 ? 'ws-muted' : 'ws-title text-primary'}
          role="status"
          aria-live="polite"
        >
          {newCount === 0 ? t.orders.noNew : t.orders.newWaiting(newCount)}
        </p>
        <div className="ws-body-sm flex flex-wrap items-center gap-x-5">
          <LiveBadge status={live} />
          <CheckField
            label={t.orders.sound}
            checked={sound}
            onChange={(e) => {
              setSoundEnabled(e.target.checked);
              if (e.target.checked) playChime();
            }}
          />
        </div>
      </div>
      {s.status !== 'ACTIVE' && (
        <Alert>{t.orders.branchNotActive(t.storeStatus[s.status] ?? s.status)}</Alert>
      )}
      {selected && (
        <OrderPanel
          storeId={storeId}
          orderId={selected}
          currency={s.currency}
          timezone={s.timezone}
          now={now}
          onClose={() => setSelected(null)}
        />
      )}
      {upcoming.length > 0 && (
        <UpcomingOrders orders={upcoming} currency={s.currency} onOpen={setSelected} />
      )}
      <div className="grid gap-3 md:auto-cols-[minmax(11.5rem,1fr)] md:grid-flow-col md:overflow-x-auto md:pb-2">
        {COLUMNS.map((col) => {
          const items = onBoard.filter(col.holds);
          const title = t.orders.columns[col.key] ?? col.key;
          return (
            <section
              key={col.key}
              className="rounded-card bg-surface-sunken p-3 md:min-h-[24rem]"
              data-testid={`column-${col.key}`}
              aria-label={title}
            >
              <h2 className="ws-title-sm mb-3 flex items-center justify-between gap-2 px-1">
                {title}
                <span
                  className={`grid h-7 min-w-7 place-items-center rounded-full px-2 text-sm tabular-nums ${
                    col.key === 'PLACED' && items.length > 0
                      ? 'bg-primary text-on-primary'
                      : 'bg-surface text-text-muted'
                  }`}
                >
                  {items.length}
                </span>
              </h2>
              <div className="space-y-3">
                {items.length === 0 && (
                  <p className="ws-caption ws-muted px-1">{t.orders.nothingHere}</p>
                )}
                {items.map((o) => (
                  <OrderCard
                    key={o.id}
                    storeId={storeId}
                    order={o}
                    currency={s.currency}
                    timezone={s.timezone}
                    now={now}
                    fetchedAt={fetchedAt}
                    serverNow={serverNow}
                    onOpen={() => setSelected(o.id)}
                  />
                ))}
              </div>
            </section>
          );
        })}
      </div>
      {finished.length > 0 && (
        <Card title={t.orders.recentlyFinished}>
          <ul className="divide-y divide-border ws-body-sm" data-testid="finished-orders">
            {finished.map((o) => (
              <li
                key={o.id}
                className="flex items-center gap-4 py-3"
                data-testid={`finished-${o.id}`}
              >
                <button
                  type="button"
                  dir="ltr"
                  className="link font-semibold tabular-nums"
                  onClick={() => setSelected(o.id)}
                >
                  {orderRef(o.orderNumber)}
                </button>
                <span>{statusText(t, o.status)}</span>
                {o.deliveryWindow && <WindowLine window={o.deliveryWindow} />}
                <span className="ms-auto">
                  <Money minor={o.payableMinor} currency={s.currency} />
                </span>
              </li>
            ))}
          </ul>
        </Card>
      )}
    </div>
  );
}

function secondsLeft(order: Order, now: number, fetchedAt: number): number | null {
  if (order.secondsToAccept === null) return null;
  return Math.max(0, order.secondsToAccept - Math.floor((now - fetchedAt) / 1000));
}

/** "For later", with the day, date and window on the store's clock. */
function WindowLine({ window }: { window: DeliveryWindow }) {
  const t = useT();
  const locale = intlLocale(useLocale());
  return (
    <span className="ws-body-sm flex items-start gap-1" data-testid="delivery-window">
      <Icon name="clock" small className="mt-0.5 flex-none" />
      <span>
        <span className="font-semibold">{t.later.badge}</span>
        {' · '}
        {windowText(t.later, window, locale)}
      </span>
    </span>
  );
}

/** What the customer was told about the arrival (D-175), on the branch's clock. */
function ArrivalLine({ order, timezone }: { order: Pick<Order, 'arrival'>; timezone: string }) {
  const t = useT();
  const locale = intlLocale(useLocale());
  const { arrival } = order;
  if (!arrival) return null;
  return (
    <p
      className={`ws-body-sm flex items-start gap-1 ${arrival.isLate ? 'font-semibold text-danger' : ''}`}
      data-testid="arrival"
      data-late={arrival.isLate || undefined}
    >
      <Icon name="clock" small className="mt-0.5 flex-none" />
      <span>{arrivalText(t.orders.arrival, arrival, timezone, locale)}</span>
    </p>
  );
}

/** When to start, and why it cannot be started yet. */
function StartLine({
  order,
  serverNow,
}: {
  order: Pick<Order, 'status' | 'deliveryWindow' | 'startBy' | 'cancellationDeadline'>;
  serverNow: number;
}) {
  const t = useT();
  const locale = intlLocale(useLocale());
  const window = order.deliveryWindow;
  if (!window || !['PLACED', 'ACCEPTED'].includes(order.status)) return null;
  return (
    <div className="ws-body-sm space-y-1">
      {order.startBy && (
        <p className="font-semibold" data-testid="start-by">
          {t.later.startBy(onStoreClock(order.startBy, window, locale))}
        </p>
      )}
      {order.status === 'ACCEPTED' && order.cancellationDeadline && !mayStart(order, serverNow) && (
        <p className="ws-muted" data-testid="start-not-yet">
          {t.later.startNotYet(onStoreClock(order.cancellationDeadline, window, locale))}
        </p>
      )}
    </div>
  );
}

/** The step the store may take now; "Start preparing" waits for the cancellation deadline. */
function nextAction(
  order: Pick<Order, 'status' | 'cancellationDeadline'>,
  serverNow: number,
): Action | undefined {
  const next = NEXT[order.status];
  return next === 'start-preparing' && !mayStart(order, serverNow) ? undefined : next;
}

/** Accepted later orders that cannot be started yet: off the board, the earliest first. */
function UpcomingOrders({
  orders,
  currency,
  onOpen,
}: {
  orders: Order[];
  currency: Currency;
  onOpen: (orderId: string) => void;
}) {
  const t = useT();
  const locale = intlLocale(useLocale());
  return (
    <Card title={t.later.upcomingTitle(orders.length)} data-testid="upcoming-orders">
      <p className="ws-body-sm ws-muted mb-2">{t.later.upcomingIntro}</p>
      <ul className="divide-y divide-border">
        {orders.map((o) => (
          <li
            key={o.id}
            data-testid={`upcoming-${o.id}`}
            className="flex flex-wrap items-center gap-x-5 gap-y-1 py-3"
          >
            <button
              type="button"
              dir="ltr"
              className="link font-semibold tabular-nums"
              onClick={() => onOpen(o.id)}
            >
              {orderRef(o.orderNumber)}
            </button>
            {o.deliveryWindow && <WindowLine window={o.deliveryWindow} />}
            {o.startBy && o.deliveryWindow && (
              <span className="ws-body-sm" data-testid="start-by">
                {t.later.startBy(onStoreClock(o.startBy, o.deliveryWindow, locale))}
              </span>
            )}
            <DeliveryBadge order={o} />
            <span className="ws-body-sm ws-muted ms-auto">
              {t.orders.items(o.itemCount)} · <Money minor={o.payableMinor} currency={currency} />
            </span>
          </li>
        ))}
      </ul>
    </Card>
  );
}

function Countdown({ seconds }: { seconds: number }) {
  const t = useT();
  const urgent = seconds <= 60;
  return (
    <Badge tone={urgent ? 'red' : 'amber'}>
      <Icon name="clock" small className="size-4" />
      <span data-testid="countdown" className="font-semibold tabular-nums">
        {seconds === 0 ? t.orders.timeUp : t.orders.leftToAccept(timeLeft(seconds))}
      </span>
    </Badge>
  );
}

/** Runs one order action with a fresh Idempotency-Key per click, then refreshes the board. */
function useOrderAction(storeId: string) {
  const queryClient = useQueryClient();
  const actionFn = useServerFn(orderAction);
  return useMutation({
    mutationFn: (
      input:
        | { action: Action; orderId: string; expectedStatus: string }
        | {
            action: 'reject';
            orderId: string;
            expectedStatus: string;
            reasonCode: string;
            note?: string;
          },
    ) =>
      actionFn({
        data: { ...input, idempotencyKey: crypto.randomUUID() } as Parameters<
          typeof actionFn
        >[0]['data'],
      }),
    onSettled: async (_result, _error, input) => {
      await queryClient.invalidateQueries({ queryKey: ordersKey(storeId) });
      await queryClient.invalidateQueries({ queryKey: orderKey(input.orderId) });
      await queryClient.invalidateQueries({ queryKey: waitingKey });
      await queryClient.invalidateQueries({ queryKey: toStartKey });
    },
  });
}

function OrderCard({
  storeId,
  order,
  currency,
  timezone,
  now,
  fetchedAt,
  serverNow,
  onOpen,
}: {
  storeId: string;
  order: Order;
  currency: Currency;
  timezone: string;
  now: number;
  fetchedAt: number;
  serverNow: number;
  onOpen: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const act = useOrderAction(storeId);
  const next = nextAction(order, serverNow);
  const left = secondsLeft(order, now, fetchedAt);
  return (
    <article
      className="ws-ticket p-3"
      data-new={order.status === 'PLACED' || undefined}
      data-testid={`order-${order.id}`}
    >
      <div>
        <button type="button" dir="ltr" className="ws-title tabular-nums" onClick={onOpen}>
          {orderRef(order.orderNumber)}
        </button>
        <p className="ws-body-sm flex flex-wrap justify-between gap-x-2">
          <span className="ws-muted">{t.orders.items(order.itemCount)}</span>
          <span className="ws-num font-semibold">
            <Money minor={order.payableMinor} currency={currency} />
          </span>
        </p>
      </div>
      {order.deliveryWindow && <WindowLine window={order.deliveryWindow} />}
      <StartLine order={order} serverNow={serverNow} />
      <ArrivalLine order={order} timezone={timezone} />
      {(left !== null || order.deliveryStatus) && (
        <div className="flex flex-wrap gap-2">
          {left !== null && <Countdown seconds={left} />}
          <DeliveryBadge order={order} />
        </div>
      )}
      {order.notes && (
        <p className="ws-body-sm rounded-sm bg-warning-soft px-3 py-2">“{order.notes}”</p>
      )}
      {order.deliveryIncident?.open && !order.deliveryIncident.returnConfirmed && (
        <Button variant="danger" size="sm" onClick={onOpen}>
          {t.orders.confirmReturnLink}
        </Button>
      )}
      {act.data && !act.data.ok && <Alert>{describe(act.data.error)}</Alert>}
      {next && (
        <Button
          variant={order.status === 'PLACED' ? 'primary' : 'soft'}
          disabled={!hydrated || act.isPending || (order.status === 'PLACED' && left === 0)}
          onClick={() =>
            act.mutate({ action: next, orderId: order.id, expectedStatus: order.status })
          }
        >
          {t.orders.next[next]}
        </Button>
      )}
      <Button variant={order.status === 'PLACED' ? 'ghost' : 'quiet'} size="sm" onClick={onOpen}>
        {order.status === 'PLACED' ? t.orders.detailsReject : t.orders.details}
      </Button>
    </article>
  );
}

function OrderPanel({
  storeId,
  orderId,
  currency,
  timezone,
  now,
  onClose,
}: {
  storeId: string;
  orderId: string;
  currency: Currency;
  timezone: string;
  now: number;
  onClose: () => void;
}) {
  const t = useT();
  const locale = intlLocale(useLocale());
  const describe = useDescribeError();
  const getFn = useServerFn(getOrder);
  const detail = useQuery({
    queryKey: orderKey(orderId),
    queryFn: () => getFn({ data: { orderId } }),
    refetchInterval: REFRESH_MS,
  });
  const hydrated = useHydrated();
  const act = useOrderAction(storeId);
  const [reason, setReason] = useState<string>('OUT_OF_STOCK');
  const queryClient = useQueryClient();
  const unavailableFn = useServerFn(markItemsUnavailable);
  const [unavailable, setUnavailable] = useState<Record<string, number>>({});
  const markUnavailable = useMutation({
    mutationFn: () =>
      unavailableFn({
        data: {
          orderId,
          expectedStatus: 'PLACED',
          idempotencyKey: crypto.randomUUID(),
          items: Object.entries(unavailable)
            .filter(([, quantity]) => quantity > 0)
            .map(([orderItemId, unavailableQuantity]) => ({ orderItemId, unavailableQuantity })),
        },
      }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ordersKey(storeId) });
      await queryClient.invalidateQueries({ queryKey: orderKey(orderId) });
      await queryClient.invalidateQueries({ queryKey: waitingKey });
    },
  });

  const reference = detail.data?.ok ? orderRef(detail.data.value.orderNumber) : '';
  const drawer = (children: ReactNode) => (
    <Dialog
      kind="drawer"
      label={t.orders.orderLabel(reference)}
      onClose={onClose}
      data-testid="order-panel"
    >
      <div className="flex h-full flex-col">
        <div className="flex items-center justify-between gap-3 border-b border-border px-5 py-3">
          <h2 dir="ltr" className="ws-title-lg tabular-nums">
            {reference}
          </h2>
          <Button variant="ghost" size="sm" onClick={onClose}>
            {t.common.close}
          </Button>
        </div>
        {children}
      </div>
    </Dialog>
  );
  const message = (children: ReactNode) => drawer(<div className="p-5">{children}</div>);
  if (detail.isPending) return message(<Loading>{t.common.loading}</Loading>);
  if (detail.isError) return message(<Alert>{t.orders.loadOrderFailed}</Alert>);
  if (!detail.data.ok) return message(<Alert>{describe(detail.data.error)}</Alert>);
  const o: OrderDetail = detail.data.value;
  const left = secondsLeft(o, now, detail.dataUpdatedAt);
  const serverNow = now + (detail.data.serverNow - detail.dataUpdatedAt);
  const next = nextAction(o, serverNow);

  return drawer(
    <>
      <div className="flex-1 space-y-6 overflow-y-auto p-5">
        <div className="flex flex-wrap items-center gap-2">
          <Badge tone={o.status === 'PLACED' ? 'amber' : 'slate'}>
            <span data-testid="panel-status" data-status={o.status}>
              {statusText(t, o.status)}
            </span>
          </Badge>
          {left !== null && <Countdown seconds={left} />}
          <DeliveryBadge order={o} />
          {o.status === 'COMPLETED' && (
            <Link to="/receipts/$orderId" params={{ orderId: o.id }} className="link ws-body-sm">
              {t.receipt.link}
            </Link>
          )}
          <Link to="/support" search={{ orderId: o.id }} className="link ws-body-sm ms-auto">
            {t.support.askAboutOrder}
          </Link>
        </div>
        {o.deliveryWindow && (
          <div className="space-y-1">
            <WindowLine window={o.deliveryWindow} />
            <StartLine order={o} serverNow={serverNow} />
          </div>
        )}
        <ArrivalLine order={o} timezone={timezone} />
        {o.deliveryIncident && <ReturnBox storeId={storeId} order={o} />}
        <div>
          <ul className="divide-y divide-border" data-testid="panel-items">
            {o.items.map((item, i) => (
              <li key={i} className="py-3 first:pt-0">
                <div className="flex gap-3">
                  <span className="min-w-8 font-semibold text-primary tabular-nums">
                    {item.quantity}×
                  </span>
                  <span>
                    <bdi>{item.productName}</bdi>
                    {item.variantName && (
                      <span className="text-text-muted">
                        {' '}
                        · <bdi>{item.variantName}</bdi>
                      </span>
                    )}
                  </span>
                  <span className="ms-auto">
                    <Money minor={item.lineTotalMinor} currency={currency} />
                  </span>
                </div>
                {item.options.length > 0 && (
                  <ul className="ws-body-sm ws-muted ms-11">
                    {item.options.map((op, j) => (
                      <li key={j}>
                        <bdi>{op.groupName}</bdi>: <bdi>{op.name}</bdi>
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {o.notes && (
            <p className="mt-3 rounded-control bg-warning-soft px-4 py-3">
              {t.orders.customerNote(o.notes)}
            </p>
          )}
          {o.missingItemsPolicy && (
            <p className="ws-body-sm ws-muted mt-3">
              {t.orders.ifUnavailable}{' '}
              {t.orders.missingItems[o.missingItemsPolicy] ?? o.missingItemsPolicy}
            </p>
          )}
          {o.pendingAmendment && (
            <p
              className="mt-3 rounded-control bg-warning-soft px-4 py-3"
              data-testid="pending-amendment"
            >
              {t.orders.amendmentPending}{' '}
              <Money minor={o.pendingAmendment.proposedPayableMinor} currency={currency} />
              {' · '}
              {formatInZone(String(o.pendingAmendment.deadlineAt), timezone, locale)}
            </p>
          )}
          {o.status === 'PLACED' && !o.pendingAmendment && (
            <div className="mt-4 space-y-3 rounded-control border border-border p-4">
              <p className="font-semibold">{t.orders.markUnavailable}</p>
              {o.items
                .filter((item) => item.quantity > 0)
                .map((item) => (
                  <label key={item.orderItemId} className="flex items-center gap-2 ws-body-sm">
                    <span className="flex-1">{item.productName}</span>
                    <input
                      type="number"
                      min={0}
                      max={item.quantity}
                      step={1}
                      value={unavailable[item.orderItemId] ?? 0}
                      aria-label={`${t.orders.unavailableQuantity}: ${item.productName}`}
                      onChange={(e) =>
                        setUnavailable((old) => ({
                          ...old,
                          [item.orderItemId]: Number(e.target.value),
                        }))
                      }
                      className="ws-input min-h-11 w-20 text-end"
                      dir="ltr"
                    />
                  </label>
                ))}
              {markUnavailable.data && !markUnavailable.data.ok && (
                <Alert>{describe(markUnavailable.data.error)}</Alert>
              )}
              <Button
                variant="ghost"
                size="sm"
                disabled={
                  !hydrated ||
                  markUnavailable.isPending ||
                  !Object.values(unavailable).some((n) => n > 0)
                }
                onClick={() => markUnavailable.mutate()}
              >
                {t.orders.markUnavailable}
              </Button>
            </div>
          )}
        </div>
        <dl className="grid grid-cols-[1fr_auto] gap-x-6 gap-y-2 border-t border-border pt-4">
          <dt className="text-text-muted">{t.orders.itemsTotal}</dt>
          <dd className="text-end">
            <Money minor={o.totals.itemsSubtotalMinor} currency={currency} />
          </dd>
          {(
            [
              ['store', t.orders.storeDiscount, o.totals.merchantDiscountMinor],
              ['platform', t.orders.platformDiscount, o.totals.platformDiscountMinor],
            ] as const
          )
            .filter(([, , minor]) => minor !== '0')
            .map(([payer, label, minor]) => (
              <div key={payer} className="contents">
                <dt className="text-text-muted">{label}</dt>
                <dd className="text-end" data-testid={`discount-${payer}`}>
                  <bdi dir="ltr">−{formatMoney(minor, currency)}</bdi>
                </dd>
              </div>
            ))}
          <dt className="text-text-muted">{t.orders.deliveryFee}</dt>
          <dd className="text-end">
            <Money minor={o.totals.deliveryFeeMinor} currency={currency} />
          </dd>
          {o.totals.cashRoundingMinor !== '0' && (
            <>
              <dt className="text-text-muted">{t.orders.cashRounding}</dt>
              <dd className="text-end">
                <bdi dir="ltr">
                  {o.totals.cashRoundingMinor.startsWith('-') ? '−' : '+'}
                  {formatMoney(o.totals.cashRoundingMinor.replace('-', ''), currency)}
                </bdi>
              </dd>
            </>
          )}
          <dt className="ws-title-sm">{t.orders.customerPays}</dt>
          <dd className="ws-price text-end" data-testid="panel-total">
            <Money minor={o.totals.payableMinor} currency={currency} />
          </dd>
          <dt className="text-text-muted">{t.orders.payment}</dt>
          <dd className="text-end">
            {o.paymentMethod === 'CASH' ? t.orders.cashOnDelivery : t.orders.paidOnline}
            {o.payment &&
              o.payment.status !== 'EXPECTED' &&
              ` (${t.orders.paymentStatus[o.payment.status] ?? o.payment.status})`}
          </dd>
          <dt className="text-text-muted">{t.orders.deliveryRow}</dt>
          <dd className="text-end">
            {o.deliveryMode === 'STORE_ONLY' ? t.orders.yourCourier : t.orders.platformCourier}
          </dd>
        </dl>

        <ol className="ws-caption ws-muted space-y-1 border-t border-border pt-4">
          {o.history.map((h, i) => (
            <li key={i}>
              {formatInZone(String(h.createdAt), timezone, locale)} · {statusText(t, h.toStatus)}
              {h.reasonCode && ` (${t.orders.rejectReasons[h.reasonCode] ?? h.reasonCode})`}
            </li>
          ))}
        </ol>
      </div>

      {(next || (act.data && !act.data.ok)) && (
        <div className="space-y-3 border-t border-border bg-surface p-5">
          {act.data && !act.data.ok && <Alert>{describe(act.data.error)}</Alert>}
          {next && (
            <Button
              className="w-full"
              disabled={!hydrated || act.isPending || (o.status === 'PLACED' && left === 0)}
              onClick={() => act.mutate({ action: next, orderId: o.id, expectedStatus: o.status })}
            >
              {t.orders.next[next]}
            </Button>
          )}
          {o.status === 'PLACED' && (
            <div className="flex items-end gap-3">
              <div className="min-w-0 flex-1">
                <SelectField
                  label={t.orders.rejectReason}
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                >
                  {REJECT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {t.orders.rejectReasons[r] ?? r}
                    </option>
                  ))}
                </SelectField>
              </div>
              <Button
                variant="danger"
                disabled={!hydrated || act.isPending}
                onClick={() => {
                  if (window.confirm(t.orders.confirmReject(orderRef(o.orderNumber)))) {
                    act.mutate({
                      action: 'reject',
                      orderId: o.id,
                      expectedStatus: o.status,
                      reasonCode: reason,
                    });
                  }
                }}
              >
                {t.orders.rejectOrder}
              </Button>
            </div>
          )}
        </div>
      )}
    </>,
  );
}

/**
 * After a failed delivery the courier brings the goods back; the branch confirms it here so
 * support can close the order (D-009). Nothing goes back into stock automatically.
 */
function ReturnBox({ storeId, order }: { storeId: string; order: OrderDetail }) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const queryClient = useQueryClient();
  const confirmFn = useServerFn(confirmReturn);
  const confirm = useMutation({
    mutationFn: () => confirmFn({ data: { orderId: order.id } }),
    onSettled: async () => {
      await queryClient.invalidateQueries({ queryKey: ordersKey(storeId) });
      await queryClient.invalidateQueries({ queryKey: orderKey(order.id) });
    },
  });
  const incident = order.deliveryIncident;
  if (!incident) return null;
  const cause = t.orders.incidentCause[incident.cause] ?? incident.cause;
  return (
    <div className="space-y-3 rounded-control bg-danger-soft p-4" data-testid="return-box">
      <p className="font-semibold text-danger">{t.orders.failed(cause)}</p>
      {!incident.open ? (
        <p>{t.orders.supportClosed}</p>
      ) : incident.returnConfirmed ? (
        <p data-testid="return-confirmed">{t.orders.returnConfirmed}</p>
      ) : (
        <>
          <p>{t.orders.bringingBack}</p>
          {confirm.data && !confirm.data.ok && <Alert>{describe(confirm.data.error)}</Alert>}
          <Button
            disabled={!hydrated || confirm.isPending}
            onClick={() => {
              if (window.confirm(t.orders.confirmGoodsBack(orderRef(order.orderNumber)))) {
                confirm.mutate();
              }
            }}
          >
            {t.orders.goodsReturned}
          </Button>
        </>
      )}
    </div>
  );
}

/** Whether the board is receiving live updates (it keeps refreshing either way). */
function LiveBadge({ status }: { status: LiveStatus }) {
  const t = useT();
  const [label, tone] =
    status === 'live'
      ? [t.orders.live, 'bg-success']
      : status === 'connecting'
        ? [t.orders.connecting, 'bg-warning']
        : [t.orders.polling, 'bg-border-strong'];
  return (
    <span
      className="flex items-center gap-1 text-text-muted"
      data-testid="live-status"
      data-status={status}
    >
      <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${tone}`} />
      {label}
    </span>
  );
}
