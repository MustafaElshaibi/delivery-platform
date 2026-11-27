import type { components } from '@dp/api-client';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { createFileRoute } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { Alert, Badge, Button, Card, describeFailure, SelectField } from '../../components/ui';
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

const COLUMNS: { key: string; title: string; holds: (o: Order) => boolean }[] = [
  { key: 'PLACED', title: 'New', holds: (o) => o.status === 'PLACED' },
  { key: 'ACCEPTED', title: 'Accepted', holds: (o) => o.status === 'ACCEPTED' },
  { key: 'PREPARING', title: 'Preparing', holds: (o) => o.status === 'PREPARING' },
  {
    key: 'READY',
    title: 'Ready for pickup',
    holds: (o) => o.status === 'READY' && !withCourier(o),
  },
  { key: 'WITH_COURIER', title: 'With the courier', holds: withCourier },
];

type Tone = 'green' | 'amber' | 'slate' | 'red';

/** Where the platform courier is, in the branch's words (no delivery before acceptance). */
const DELIVERY_LABEL: Record<string, { text: string; tone: Tone }> = {
  PENDING: { text: 'Courier search starts soon', tone: 'slate' },
  SEARCHING: { text: 'Finding a courier', tone: 'amber' },
  ASSIGNED: { text: 'Courier on the way to you', tone: 'green' },
  AT_STORE: { text: 'Courier is here', tone: 'green' },
  PICKED_UP: { text: 'Picked up', tone: 'slate' },
  EN_ROUTE: { text: 'On the way to the customer', tone: 'slate' },
  DELIVERED: { text: 'Delivered', tone: 'green' },
  FAILED: { text: 'Delivery problem', tone: 'red' },
  RETURNED: { text: 'Returned to the branch', tone: 'slate' },
  CANCELLED: { text: 'Delivery cancelled', tone: 'slate' },
};

function DeliveryBadge({ order }: { order: Order }) {
  const label = order.deliveryStatus ? DELIVERY_LABEL[order.deliveryStatus] : undefined;
  if (!label) return null;
  return (
    <Badge tone={label.tone}>
      <span data-testid="delivery-status">{label.text}</span>
    </Badge>
  );
}

const NEXT: Record<string, { action: Action; label: string } | undefined> = {
  PLACED: { action: 'accept', label: 'Accept' },
  ACCEPTED: { action: 'start-preparing', label: 'Start preparing' },
  PREPARING: { action: 'ready', label: 'Mark ready' },
};

const REJECT_LABEL: Record<string, string> = {
  OUT_OF_STOCK: 'Items out of stock',
  TOO_BUSY: 'Too busy',
  CLOSING: 'Closing soon',
  CANNOT_PREPARE: 'Cannot prepare this order',
  OTHER: 'Other reason',
};

const STATUS_LABEL: Record<string, string> = {
  PLACED: 'New',
  ACCEPTED: 'Accepted',
  PREPARING: 'Preparing',
  READY: 'Ready',
  COMPLETED: 'Delivered',
  REJECTED: 'Rejected',
  EXPIRED: 'Expired (not accepted in time)',
  CANCELLED: 'Cancelled',
  FULFILLMENT_FAILED: 'Delivery failed',
};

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

function OrdersPage() {
  const { storeId } = Route.useParams();
  const { store, can } = useBranch(storeId);
  const listFn = useServerFn(listOrders);
  const queryClient = useQueryClient();
  const [sound, setSound] = useState(true);
  useEffect(() => setSound(soundEnabled()), []);
  const live = useLive((event, payload) => {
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
    const base = 'Delivery Platform · Merchant';
    document.title = newCount > 0 ? `(${newCount}) New orders · ${base}` : base;
    return () => {
      document.title = base;
    };
  }, [newCount]);

  if (!store.data?.ok) return null;
  if (!can('orders.handle')) {
    return <Alert>Your role in this merchant does not include handling orders.</Alert>;
  }
  if (orders.isPending) return <p className="text-sm text-slate-500">Loading orders…</p>;
  if (orders.isError) return <Alert>Could not load orders. Retrying…</Alert>;
  if (!orders.data.ok) return <Alert>{describeFailure(orders.data.error)}</Alert>;

  const s = store.data.value;
  const fetchedAt = orders.dataUpdatedAt;
  const finished = list.filter((o) => !COLUMNS.some((c) => c.holds(o))).slice(0, 10);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <p className="text-sm text-slate-500" role="status" aria-live="polite">
          {newCount === 0
            ? 'No new orders.'
            : `${newCount} new order${newCount === 1 ? '' : 's'} waiting for you.`}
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
            Sound for new orders
          </label>
        </div>
      </div>
      {s.status !== 'ACTIVE' && (
        <Alert>The branch is {s.status.toLowerCase()}: customers cannot place new orders.</Alert>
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
          return (
            <section
              key={col.key}
              className="rounded-xl border border-slate-200 bg-slate-100/60 p-3"
              data-testid={`column-${col.key}`}
              aria-label={col.title}
            >
              <h2 className="mb-3 flex items-center justify-between text-sm font-semibold">
                {col.title}
                <Badge tone={col.key === 'PLACED' && items.length > 0 ? 'amber' : 'slate'}>
                  {items.length}
                </Badge>
              </h2>
              <div className="space-y-3">
                {items.length === 0 && <p className="text-xs text-slate-400">Nothing here.</p>}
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
        <Card title="Recently finished">
          <ul className="divide-y divide-slate-100 text-sm" data-testid="finished-orders">
            {finished.map((o) => (
              <li
                key={o.id}
                className="flex items-center gap-3 py-2"
                data-testid={`finished-${o.id}`}
              >
                <button
                  type="button"
                  className="font-mono underline"
                  onClick={() => setSelected(o.id)}
                >
                  {shortRef(o.id)}
                </button>
                <span>{STATUS_LABEL[o.status] ?? o.status}</span>
                <span className="ml-auto">{formatMoney(o.payableMinor, s.currency)}</span>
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
  const mm = Math.floor(seconds / 60);
  const ss = String(seconds % 60).padStart(2, '0');
  const urgent = seconds <= 60;
  return (
    <span
      data-testid="countdown"
      className={`font-mono text-xs ${urgent ? 'font-semibold text-red-600' : 'text-slate-600'}`}
    >
      {seconds === 0 ? 'Time is up' : `${mm}:${ss} left to accept`}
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
        <button type="button" className="font-mono font-semibold underline" onClick={onOpen}>
          {shortRef(order.id)}
        </button>
        <span className="text-slate-500">
          {order.itemCount} item{order.itemCount === 1 ? '' : 's'}
        </span>
        <span className="ml-auto font-medium">{formatMoney(order.payableMinor, currency)}</span>
      </div>
      {order.notes && <p className="rounded bg-amber-50 px-2 py-1 text-xs">“{order.notes}”</p>}
      {left !== null && <Countdown seconds={left} />}
      <DeliveryBadge order={order} />
      {order.deliveryIncident?.open && !order.deliveryIncident.returnConfirmed && (
        <button type="button" className="block text-xs text-red-700 underline" onClick={onOpen}>
          Confirm when the goods are back
        </button>
      )}
      {act.data && !act.data.ok && <Alert>{describeFailure(act.data.error)}</Alert>}
      <div className="flex gap-2">
        {next && (
          <Button
            className="flex-1"
            disabled={!hydrated || act.isPending || (order.status === 'PLACED' && left === 0)}
            onClick={() =>
              act.mutate({ action: next.action, orderId: order.id, expectedStatus: order.status })
            }
          >
            {next.label}
          </Button>
        )}
        {order.status === 'PLACED' && (
          <Button variant="ghost" onClick={onOpen}>
            Details / reject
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
  const getFn = useServerFn(getOrder);
  const detail = useQuery({
    queryKey: orderKey(orderId),
    queryFn: () => getFn({ data: { orderId } }),
    refetchInterval: REFRESH_MS,
  });
  const hydrated = useHydrated();
  const act = useOrderAction(storeId);
  const [reason, setReason] = useState<string>('OUT_OF_STOCK');

  if (detail.isPending) return <Card title={shortRef(orderId)}>Loading…</Card>;
  if (detail.isError) return <Alert>Could not load the order.</Alert>;
  if (!detail.data.ok) return <Alert>{describeFailure(detail.data.error)}</Alert>;
  const o: OrderDetail = detail.data.value;
  const left = secondsLeft(o, now, detail.dataUpdatedAt);
  const next = NEXT[o.status];

  return (
    <section
      className="rounded-xl border-2 border-slate-900 bg-white p-6 shadow-sm"
      data-testid="order-panel"
      aria-label={`Order ${shortRef(o.id)}`}
    >
      <div className="mb-4 flex flex-wrap items-center gap-3">
        <h2 className="font-mono text-lg font-semibold">{shortRef(o.id)}</h2>
        <Badge tone={o.status === 'PLACED' ? 'amber' : 'slate'}>
          <span data-testid="panel-status">{STATUS_LABEL[o.status] ?? o.status}</span>
        </Badge>
        {left !== null && <Countdown seconds={left} />}
        <DeliveryBadge order={o} />
        <Button variant="ghost" className="ml-auto" onClick={onClose}>
          Close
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
                    {item.productName}
                    {item.variantName && (
                      <span className="text-slate-500"> · {item.variantName}</span>
                    )}
                  </span>
                  <span className="ml-auto">{formatMoney(item.lineTotalMinor, currency)}</span>
                </div>
                {item.options.length > 0 && (
                  <ul className="ml-7 text-xs text-slate-600">
                    {item.options.map((op, j) => (
                      <li key={j}>
                        {op.groupName}: {op.name}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
          {o.notes && (
            <p className="mt-3 rounded bg-amber-50 px-3 py-2 text-sm">Customer note: “{o.notes}”</p>
          )}
          {o.missingItemsPolicy && (
            <p className="mt-2 text-xs text-slate-600">
              If an item is unavailable:{' '}
              {
                {
                  REMOVE_AND_CONTINUE: 'remove it and continue',
                  ASK_ME: 'ask the customer first',
                  CANCEL_ORDER: 'cancel the order',
                }[o.missingItemsPolicy]
              }
            </p>
          )}
        </div>
        <dl className="grid grid-cols-2 gap-1 text-sm">
          <dt className="text-slate-500">Items</dt>
          <dd className="text-right">{formatMoney(o.totals.itemsSubtotalMinor, currency)}</dd>
          <dt className="text-slate-500">Delivery fee</dt>
          <dd className="text-right">{formatMoney(o.totals.deliveryFeeMinor, currency)}</dd>
          {o.totals.cashRoundingMinor !== '0' && (
            <>
              <dt className="text-slate-500">Cash rounding</dt>
              <dd className="text-right">
                {o.totals.cashRoundingMinor.startsWith('-') ? '−' : '+'}
                {formatMoney(o.totals.cashRoundingMinor.replace('-', ''), currency)}
              </dd>
            </>
          )}
          <dt className="font-semibold">Customer pays</dt>
          <dd className="text-right font-semibold" data-testid="panel-total">
            {formatMoney(o.totals.payableMinor, currency)}
          </dd>
          <dt className="text-slate-500">Payment</dt>
          <dd className="text-right">
            {o.paymentMethod === 'CASH' ? 'Cash on delivery' : o.paymentMethod}
            {o.payment && o.payment.status !== 'EXPECTED' && ` (${o.payment.status.toLowerCase()})`}
          </dd>
          <dt className="text-slate-500">Delivery</dt>
          <dd className="text-right">
            {o.deliveryMode === 'STORE_ONLY' ? 'Your courier' : 'Platform courier'}
          </dd>
        </dl>
      </div>

      <ol className="mt-4 flex flex-wrap gap-x-4 gap-y-1 text-xs text-slate-500">
        {o.history.map((h, i) => (
          <li key={i}>
            {formatInZone(String(h.createdAt), timezone)} · {STATUS_LABEL[h.toStatus] ?? h.toStatus}
            {h.reasonCode && ` (${REJECT_LABEL[h.reasonCode] ?? h.reasonCode})`}
          </li>
        ))}
      </ol>

      {o.deliveryIncident && <ReturnBox storeId={storeId} order={o} />}

      <div className="mt-4 space-y-3">
        {act.data && !act.data.ok && <Alert>{describeFailure(act.data.error)}</Alert>}
        <div className="flex flex-wrap items-end gap-3">
          {next && (
            <Button
              disabled={!hydrated || act.isPending || (o.status === 'PLACED' && left === 0)}
              onClick={() =>
                act.mutate({ action: next.action, orderId: o.id, expectedStatus: o.status })
              }
            >
              {next.label}
            </Button>
          )}
          {o.status === 'PLACED' && (
            <>
              <div className="w-56">
                <SelectField
                  label="Reject reason"
                  value={reason}
                  onChange={(e) => setReason(e.target.value)}
                >
                  {REJECT_REASONS.map((r) => (
                    <option key={r} value={r}>
                      {REJECT_LABEL[r]}
                    </option>
                  ))}
                </SelectField>
              </div>
              <Button
                variant="danger"
                disabled={!hydrated || act.isPending}
                onClick={() => {
                  if (window.confirm(`Reject order ${shortRef(o.id)}? The customer is told why.`)) {
                    act.mutate({
                      action: 'reject',
                      orderId: o.id,
                      expectedStatus: o.status,
                      reasonCode: reason,
                    });
                  }
                }}
              >
                Reject order
              </Button>
            </>
          )}
        </div>
      </div>
    </section>
  );
}

const INCIDENT_CAUSE: Record<string, string> = {
  CUSTOMER_UNREACHABLE: 'the customer could not be reached',
  INCORRECT_ADDRESS: 'the address was wrong',
  CUSTOMER_REFUSED: 'the customer refused the order',
  COURIER_PROBLEM: 'a courier problem',
  MERCHANT_ERROR: 'a problem with the order',
  GOODS_DAMAGED_OR_MISSING: 'goods damaged or missing',
  PLATFORM_FAILURE: 'a platform problem',
  SAFETY_INCIDENT: 'a safety incident',
};

/**
 * After a failed delivery the courier brings the goods back; the branch confirms it here so
 * support can close the order (D-009). Nothing goes back into stock automatically.
 */
function ReturnBox({ storeId, order }: { storeId: string; order: OrderDetail }) {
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
  const cause = INCIDENT_CAUSE[incident.cause] ?? incident.cause;
  return (
    <div
      className="mt-4 space-y-2 rounded-lg border border-red-200 bg-red-50 p-4 text-sm"
      data-testid="return-box"
    >
      <p className="font-medium text-red-800">The delivery failed: {cause}.</p>
      {!incident.open ? (
        <p>Support has closed this delivery.</p>
      ) : incident.returnConfirmed ? (
        <p data-testid="return-confirmed">
          You confirmed the goods are back. Support will close the order.
        </p>
      ) : (
        <>
          <p>
            The courier is bringing the goods back. When they are in your hands, confirm it here.
            Put items back on sale yourself only if they are still fit to sell.
          </p>
          {confirm.data && !confirm.data.ok && <Alert>{describeFailure(confirm.data.error)}</Alert>}
          <Button
            disabled={!hydrated || confirm.isPending}
            onClick={() => {
              if (
                window.confirm(`Confirm that the goods of order ${shortRef(order.id)} are back?`)
              ) {
                confirm.mutate();
              }
            }}
          >
            Goods returned
          </Button>
        </>
      )}
    </div>
  );
}

/** Whether the board is receiving live updates (it keeps refreshing either way). */
function LiveBadge({ status }: { status: LiveStatus }) {
  const [label, tone] =
    status === 'live'
      ? ['Live', 'bg-emerald-500']
      : status === 'connecting'
        ? ['Connecting…', 'bg-amber-400']
        : ['Refreshing every few seconds', 'bg-slate-400'];
  return (
    <span className="flex items-center gap-1 text-slate-600" data-testid="live-status">
      <span aria-hidden className={`inline-block h-2 w-2 rounded-full ${tone}`} />
      {label}
    </span>
  );
}
