import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, SelectField } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import type { Messages } from '../../i18n/messages.en';
import { useAppName } from '../../lib/branding';
import { orderKey, ordersKey, type StoreView, useBranch } from '../../lib/branch';
import { formatMoney } from '../../lib/money';
import { playChime, setSoundEnabled, soundEnabled } from '../../lib/chime';
import { type LiveStatus, useLive } from '../../lib/live';
import { useHydrated } from '../../lib/use-hydrated';
import { formatInZone } from '../../lib/zoned-time';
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
export const Route = createFileRoute('/_authed/stores/$storeId/orders')({ component: OrdersPage });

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

type Tone = 'green' | 'amber' | 'slate' | 'red';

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

/** Short, readable reference staff can say aloud (last 6 characters of the id). */
export const shortRef = (id: string) => `#${id.replace(/-/g, '').slice(-6).toUpperCase()}`;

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
  const [sound, setSound] = useState(true);
  useEffect(() => setSound(soundEnabled()), []);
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
  const now = useNow();

  const list = orders.data?.ok ? orders.data.value : [];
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
  if (orders.isPending) return <p className="text-sm text-slate-500">{t.orders.loading}</p>;
  if (orders.isError) return <Alert>{t.orders.loadFailed}</Alert>;
  if (!orders.data.ok) return <Alert>{describe(orders.data.error)}</Alert>;

  const s = store.data.value;
  const fetchedAt = orders.dataUpdatedAt;
  const finished = list.filter((o) => !COLUMNS.some((c) => c.holds(o))).slice(0, 10);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500" role="status" aria-live="polite">
          {newCount === 0 ? t.orders.noNew : t.orders.newWaiting(newCount)}
        </p>
        <div className="flex items-center gap-3 text-sm">
          <LiveBadge status={live} />
          <label className="flex items-center gap-1 text-slate-600">
            <input
              type="checkbox"
              checked={sound}
              onChange={(e) => {
                setSound(e.target.checked);
                setSoundEnabled(e.target.checked);
                if (e.target.checked) playChime();
              }}
            />
            {t.orders.sound}
          </label>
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
      <div className="grid gap-4 md:grid-cols-3 lg:grid-cols-5">
        {COLUMNS.map((col) => {
          const items = list.filter(col.holds);
          const title = t.orders.columns[col.key] ?? col.key;
          return (
            <section
              key={col.key}
              className="rounded-xl border border-slate-200 bg-slate-100/60 p-3"
              data-testid={`column-${col.key}`}
              aria-label={title}
            >
              <h2 className="mb-3 flex items-center justify-between text-sm font-semibold">
                {title}
                <Badge tone={col.key === 'PLACED' && items.length > 0 ? 'amber' : 'slate'}>
                  {items.length}
                </Badge>
              </h2>
              <div className="space-y-3">
                {items.length === 0 && (
                  <p className="text-xs text-slate-400">{t.orders.nothingHere}</p>
                )}
                {items.map((o) => (
                  <OrderCard
                    key={o.id}
                    storeId={storeId}
                    order={o}
                    currency={s.currency}
                    now={now}
                    fetchedAt={fetchedAt}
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
          <ul className="divide-y divide-slate-100 text-sm" data-testid="finished-orders">
            {finished.map((o) => (
              <li
                key={o.id}
                className="flex items-center gap-3 py-2"
                data-testid={`finished-${o.id}`}
              >
                <button
                  type="button"
                  dir="ltr"
                  className="font-mono underline"
                  onClick={() => setSelected(o.id)}
                >
                  {shortRef(o.id)}
                </button>
                <span>{statusText(t, o.status)}</span>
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

function Countdown({ seconds }: { seconds: number }) {
  const t = useT();
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, '0');
  const urgent = seconds <= 60;
  return (
    <span
      data-testid="countdown"
      className={`text-xs ${urgent ? 'font-semibold text-red-600' : 'text-slate-600'}`}
    >
      {seconds === 0 ? t.orders.timeUp : t.orders.leftToAccept(`${mm}:${ss}`)}
    </span>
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
    },
  });
}

function OrderCard({
  storeId,
  order,
  currency,
  now,
  fetchedAt,
  onOpen,
}: {
  storeId: string;
  order: Order;
  currency: Currency;
  now: number;
  fetchedAt: number;
  onOpen: () => void;
}) {
  const t = useT();
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const act = useOrderAction(storeId);
  const next = NEXT[order.status];
  const left = secondsLeft(order, now, fetchedAt);
  return (
    <article
      className="space-y-2 rounded-lg border border-slate-200 bg-white p-3 text-sm shadow-sm"
      data-testid={`order-${order.id}`}
    >
      <div className="flex items-center gap-2">
        <button
          type="button"
          dir="ltr"
          className="font-mono font-semibold underline"
          onClick={onOpen}
        >
          {shortRef(order.id)}
        </button>
        <span className="text-slate-500">{t.orders.items(order.itemCount)}</span>
        <span className="ms-auto font-medium">
          <Money minor={order.payableMinor} currency={currency} />
        </span>
      </div>
      {order.notes && <p className="rounded bg-amber-50 px-2 py-1 text-xs">“{order.notes}”</p>}
      {left !== null && <Countdown seconds={left} />}
      <DeliveryBadge order={order} />
      {order.deliveryIncident?.open && !order.deliveryIncident.returnConfirmed && (
        <button type="button" className="block text-xs text-red-700 underline" onClick={onOpen}>
          {t.orders.confirmReturnLink}
        </button>
      )}
      {act.data && !act.data.ok && <Alert>{describe(act.data.error)}</Alert>}
      <div className="flex gap-2">
        {next && (
          <Button
            className="flex-1"
            disabled={!hydrated || act.isPending || (order.status === 'PLACED' && left === 0)}
            onClick={() =>
              act.mutate({ action: next, orderId: order.id, expectedStatus: order.status })
            }
          >
            {t.orders.next[next]}
          </Button>
        )}
        {order.status === 'PLACED' && (
          <Button variant="ghost" onClick={onOpen}>
            {t.orders.detailsReject}
          </Button>
        )}
      </div>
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
    },
  });

  if (detail.isPending) return <Card title={shortRef(orderId)}>{t.common.loading}</Card>;
  if (detail.isError) return <Alert>{t.orders.loadOrderFailed}</Alert>;
  if (!detail.data.ok) return <Alert>{describe(detail.data.error)}</Alert>;
  const o: OrderDetail = detail.data.value;
  const left = secondsLeft(o, now, detail.dataUpdatedAt);
  const next = NEXT[o.status];

  return (
    <section
      className="rounded-xl border-2 border-slate-900 bg-white p-6 shadow-sm"
      data-testid="order-panel"
      aria-label={t.orders.orderLabel(shortRef(o.id))}
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 dir="ltr" className="font-mono text-lg font-semibold">
          {shortRef(o.id)}
        </h2>
        <Badge tone={o.status === 'PLACED' ? 'amber' : 'slate'}>
          <span data-testid="panel-status" data-status={o.status}>
            {statusText(t, o.status)}
          </span>
        </Badge>
        {left !== null && <Countdown seconds={left} />}
        <DeliveryBadge order={o} />
        <Link to="/support" search={{ orderId: o.id }} className="ms-auto text-sm underline">
          {t.support.askAboutOrder}
        </Link>
        <Button variant="ghost" onClick={onClose}>
          {t.common.close}
        </Button>
      </div>
      <div className="grid gap-6 md:grid-cols-2">
        <div>
          <ul className="space-y-2 text-sm" data-testid="panel-items">
            {o.items.map((item, i) => (
              <li key={i}>
                <div className="flex gap-2">
                  <span className="font-semibold">{item.quantity}×</span>
                  <span>
                    <bdi>{item.productName}</bdi>
                    {item.variantName && (
                      <span className="text-slate-500">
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
                  <ul className="ms-7 text-xs text-slate-600">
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
            <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm">
              {t.orders.customerNote(o.notes)}
            </p>
          )}
          {o.missingItemsPolicy && (
            <p className="mt-2 text-xs text-slate-600">
              {t.orders.ifUnavailable}{' '}
              {t.orders.missingItems[o.missingItemsPolicy] ?? o.missingItemsPolicy}
            </p>
          )}
          {o.pendingAmendment && (
            <p className="mt-2 rounded bg-amber-50 p-2 text-sm" data-testid="pending-amendment">
              {t.orders.amendmentPending}{' '}
              <Money minor={o.pendingAmendment.proposedPayableMinor} currency={currency} />
              {' · '}
              {formatInZone(String(o.pendingAmendment.deadlineAt), timezone, locale)}
            </p>
          )}
          {o.status === 'PLACED' && !o.pendingAmendment && (
            <div className="mt-3 space-y-2">
              <p className="font-medium">{t.orders.markUnavailable}</p>
              {o.items
                .filter((item) => item.quantity > 0)
                .map((item) => (
                  <label key={item.orderItemId} className="flex items-center gap-2 text-sm">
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
                      className="w-20 rounded border p-1 text-end"
                      dir="ltr"
                    />
                  </label>
                ))}
              {markUnavailable.data && !markUnavailable.data.ok && (
                <Alert>{describe(markUnavailable.data.error)}</Alert>
              )}
              <Button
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
        <dl className="grid grid-cols-2 gap-1 text-sm">
          <dt className="text-slate-500">{t.orders.itemsTotal}</dt>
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
                <dt className="text-slate-500">{label}</dt>
                <dd className="text-end" data-testid={`discount-${payer}`}>
                  <bdi dir="ltr">−{formatMoney(minor, currency)}</bdi>
                </dd>
              </div>
            ))}
          <dt className="text-slate-500">{t.orders.deliveryFee}</dt>
          <dd className="text-end">
            <Money minor={o.totals.deliveryFeeMinor} currency={currency} />
          </dd>
          {o.totals.cashRoundingMinor !== '0' && (
            <>
              <dt className="text-slate-500">{t.orders.cashRounding}</dt>
              <dd className="text-end">
                <bdi dir="ltr">
                  {o.totals.cashRoundingMinor.startsWith('-') ? '−' : '+'}
                  {formatMoney(o.totals.cashRoundingMinor.replace('-', ''), currency)}
                </bdi>
              </dd>
            </>
          )}
          <dt className="font-semibold">{t.orders.customerPays}</dt>
          <dd className="text-end font-semibold" data-testid="panel-total">
            <Money minor={o.totals.payableMinor} currency={currency} />
          </dd>
          <dt className="text-slate-500">{t.orders.payment}</dt>
          <dd className="text-end">
            {o.paymentMethod === 'CASH' ? t.orders.cashOnDelivery : t.orders.paidOnline}
            {o.payment &&
              o.payment.status !== 'EXPECTED' &&
              ` (${t.orders.paymentStatus[o.payment.status] ?? o.payment.status})`}
          </dd>
          <dt className="text-slate-500">{t.orders.deliveryRow}</dt>
          <dd className="text-end">
            {o.deliveryMode === 'STORE_ONLY' ? t.orders.yourCourier : t.orders.platformCourier}
          </dd>
        </dl>
      </div>

      <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        {o.history.map((h, i) => (
          <li key={i}>
            {formatInZone(String(h.createdAt), timezone, locale)} · {statusText(t, h.toStatus)}
            {h.reasonCode && ` (${t.orders.rejectReasons[h.reasonCode] ?? h.reasonCode})`}
          </li>
        ))}
      </ol>

      {o.deliveryIncident && <ReturnBox storeId={storeId} order={o} />}

      <div className="mt-4 space-y-3">
        {act.data && !act.data.ok && <Alert>{describe(act.data.error)}</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          {next && (
            <Button
              disabled={!hydrated || act.isPending || (o.status === 'PLACED' && left === 0)}
              onClick={() => act.mutate({ action: next, orderId: o.id, expectedStatus: o.status })}
            >
              {t.orders.next[next]}
            </Button>
          )}
          {o.status === 'PLACED' && (
            <>
              <div className="w-56">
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
                  if (window.confirm(t.orders.confirmReject(shortRef(o.id)))) {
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
            </>
          )}
        </div>
      </div>
    </section>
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
    <div
      className="mt-4 space-y-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm"
      data-testid="return-box"
    >
      <p className="font-medium text-red-800">{t.orders.failed(cause)}</p>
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
              if (window.confirm(t.orders.confirmGoodsBack(shortRef(order.id)))) {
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
      ? [t.orders.live, 'bg-emerald-500']
      : status === 'connecting'
        ? [t.orders.connecting, 'bg-amber-400']
        : [t.orders.polling, 'bg-slate-400'];
  return (
    <span
      className="flex items-center gap-1 text-slate-600"
      data-testid="live-status"
      data-status={status}
    >
      <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${tone}`} />
      {label}
    </span>
  );
}
