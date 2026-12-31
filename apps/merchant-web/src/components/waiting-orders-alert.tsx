import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { intlLocale } from '../i18n/locale';
import { cancelledKey, ordersKey, toStartKey, waitingKey } from '../lib/branch';
import { playReminder, setSoundEnabled, useAudioUnlock, useSoundEnabled } from '../lib/chime';
import { onStoreClock, timeLeft, windowText } from '../lib/later';
import { useLive } from '../lib/live';
import { orderRef } from '../lib/order-ref';
import { useHydrated } from '../lib/use-hydrated';
import type { Result } from '../server/call';
import {
  dismissAlert,
  listCancelledAlerts,
  listOrdersToStart,
  listWaitingOrders,
} from '../server/orders.functions';
import { Icon, type IconName } from './icon';
import { Button } from './ui';

/** How often the reminder sounds while an order waits. */
const RING_MS = 15_000;
const REFRESH_MS = 5000;
/** While live, polling only guards against a missed event. */
const LIVE_REFRESH_MS = 10_000;
/** The start list reads ahead and counts the seconds itself, so it needs fewer reads. */
const START_REFRESH_MS = 15_000;
const SHOWN = 3;

/**
 * A list the alert polls (also in a background tab). A failed read throws, so that the last
 * answer (and the alert) stays.
 */
function useAlertList<T>(
  key: readonly string[],
  read: () => Promise<Result<T[]>>,
  refetchInterval: number | false,
) {
  return useQuery({
    queryKey: key,
    queryFn: async () => {
      const result = await read();
      if (!result.ok) throw new Error(result.error.code);
      return result.value;
    },
    refetchInterval,
    refetchIntervalInBackground: true,
  });
}

/** How many orders wait for an answer in each branch, from the list the alert keeps fresh. */
export function useWaitingByBranch(): ReadonlyMap<string, number> {
  const waitingFn = useServerFn(listWaitingOrders);
  const waiting = useAlertList(waitingKey, () => waitingFn(), false);
  const counts = new Map<string, number>();
  for (const { storeId } of waiting.data ?? []) counts.set(storeId, (counts.get(storeId) ?? 0) + 1);
  return counts;
}

/**
 * The alerts of the portal, on every page, for the branches where the member handles orders
 * (the API decides which):
 *
 * - orders whose reminder time has passed, with the time left, until answered or expired
 *   (T-ORDER-016, D-006);
 * - accepted later orders that should be started by now (D-116);
 * - later orders the customer or support cancelled after acceptance, until dismissed (D-134,
 *   D-140).
 *
 * One sound serves them all: it repeats while something waits to be answered or started, and
 * sounds once for a new cancellation. It does not depend on the live connection: it polls and
 * counts the seconds itself from the API's numbers, so it appears on time between two reads.
 */
export function WaitingOrdersAlert() {
  const t = useT();
  const locale = intlLocale(useLocale());
  const hydrated = useHydrated();
  const waitingFn = useServerFn(listWaitingOrders);
  const toStartFn = useServerFn(listOrdersToStart);
  const cancelledFn = useServerFn(listCancelledAlerts);
  const dismissFn = useServerFn(dismissAlert);
  const queryClient = useQueryClient();
  const refresh = (...keys: (readonly string[])[]) =>
    keys.forEach((queryKey) => void queryClient.invalidateQueries({ queryKey }));
  const live = useLive((event) => {
    if (event === 'notification.created') refresh(cancelledKey);
    else if (event !== 'delivery.status_changed') refresh(waitingKey, toStartKey, cancelledKey);
  });
  const every = live === 'live' ? LIVE_REFRESH_MS : REFRESH_MS;
  const waiting = useAlertList(waitingKey, () => waitingFn(), every);
  const toStart = useAlertList(toStartKey, () => toStartFn(), START_REFRESH_MS);
  const cancelled = useAlertList(cancelledKey, () => cancelledFn(), every);

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const since = (at: number) => Math.max(0, Math.floor((now - at) / 1000));

  const due = (waiting.data ?? [])
    .map((o) => ({ ...o, elapsed: since(waiting.dataUpdatedAt) }))
    .filter((o) => o.secondsToReminder - o.elapsed <= 0 && o.secondsToAccept - o.elapsed > 0)
    .map((o) => ({ ...o, left: o.secondsToAccept - o.elapsed }))
    .sort((a, b) => a.left - b.left);
  const starting = (toStart.data ?? []).filter(
    (o) => o.secondsToStart - since(toStart.dataUpdatedAt) <= 0,
  );
  const dropped = cancelled.data ?? [];

  const sound = useSoundEnabled();
  const audio = useAudioUnlock(sound && due.length + starting.length + dropped.length > 0);
  const ready = sound && audio === 'ready';
  // Changes when an order joins or leaves, not every second: it rings at once for a new one.
  const repeating = ready ? [...due, ...starting].map((o) => o.orderId).join() : '';
  useEffect(() => {
    if (!repeating) return;
    playReminder();
    const timer = setInterval(playReminder, RING_MS);
    return () => clearInterval(timer);
  }, [repeating]);
  // A cancellation sounds once; while something else already rings, that sound covers it.
  const chimed = useRef(new Set<string>());
  const news = ready ? dropped.map((o) => o.notificationId).join() : '';
  useEffect(() => {
    const fresh = news.split(',').filter((id) => id && !chimed.current.has(id));
    for (const id of fresh) chimed.current.add(id);
    if (fresh.length > 0 && !repeating) playReminder();
  }, [news]);

  const dismiss = async (notificationId: string) => {
    await dismissFn({ data: { notificationId } });
    await queryClient.invalidateQueries({ queryKey: cancelledKey });
  };

  const words = t.later;
  const announce = (title: string, numbers: string[]) =>
    numbers.length > 0 && `${title}: ${numbers.map(orderRef).join(' ')}`;
  const soundNote = (!sound || audio === 'blocked') && (
    <p className="ws-body-sm flex flex-wrap items-center gap-3">
      <span>{sound ? t.waiting.soundBlocked : t.waiting.soundOff}</span>
      {/* Any click unlocks a blocked sound; the button is where to click. */}
      <Button variant="soft" size="sm" onClick={() => setSoundEnabled(true)}>
        {t.waiting.enableSound}
      </Button>
    </p>
  );
  const first =
    due.length > 0
      ? 'waiting'
      : starting.length > 0
        ? 'start'
        : dropped.length > 0
          ? 'cancelled'
          : null;

  return (
    <>
      {/* Read out once when an order appears, not at every tick of its clock. */}
      <Announcement testId="waiting-announcement">
        {announce(
          t.waiting.title(due.length),
          due.map((o) => o.orderNumber),
        )}
      </Announcement>
      <Announcement testId="start-announcement">
        {announce(
          words.start.title(starting.length),
          starting.map((o) => o.orderNumber),
        )}
      </Announcement>
      <Announcement testId="cancelled-announcement">
        {announce(
          words.cancelled.title(dropped.length),
          dropped.map((o) => o.orderNumber),
        )}
      </Announcement>
      {first && (
        <div className="sticky top-16 z-10 max-h-[60dvh] overflow-y-auto">
          {dropped.length > 0 && (
            <Section
              id="cancelled"
              icon="alert"
              tone="bg-danger-soft"
              title={words.cancelled.title(dropped.length)}
              more={dropped.length - SHOWN}
              footer={first === 'cancelled' && soundNote}
            >
              {dropped.slice(0, SHOWN).map((o) => (
                <Line
                  key={o.notificationId}
                  testId={`cancelled-alert-${o.orderId}`}
                  number={o.orderNumber}
                  storeName={o.storeName}
                >
                  <span className="ws-body-sm font-semibold">
                    {windowText(words, o.deliveryWindow, locale)}
                  </span>
                  <span className="ws-body-sm">{words.cancelled.by[o.cancelledBy]}</span>
                  <Link
                    to="/stores/$storeId/orders"
                    params={{ storeId: o.storeId }}
                    search={{ order: o.orderId }}
                    className="link"
                    aria-label={words.cancelled.viewLabel(orderRef(o.orderNumber))}
                    onClick={() => void dismiss(o.notificationId)}
                  >
                    {words.cancelled.view}
                  </Link>
                  <Button
                    variant="ghost"
                    size="sm"
                    disabled={!hydrated}
                    aria-label={words.cancelled.dismissLabel(orderRef(o.orderNumber))}
                    onClick={() => void dismiss(o.notificationId)}
                  >
                    {words.cancelled.dismiss}
                  </Button>
                </Line>
              ))}
            </Section>
          )}
          {due.length > 0 && (
            <Section
              id="waiting"
              icon="clock"
              tone="bg-warning-soft"
              title={t.waiting.title(due.length)}
              more={due.length - SHOWN}
              footer={first === 'waiting' && soundNote}
            >
              {due.slice(0, SHOWN).map((o) => (
                <Line
                  key={o.orderId}
                  testId={`waiting-alert-${o.orderId}`}
                  number={o.orderNumber}
                  storeName={o.storeName}
                >
                  {o.deliveryWindow && (
                    <span className="ws-body-sm font-semibold" data-testid="delivery-window">
                      {words.badge}: {windowText(words, o.deliveryWindow, locale)}
                    </span>
                  )}
                  <span className="ws-body-sm font-semibold tabular-nums">
                    {t.orders.leftToAccept(timeLeft(o.left))}
                  </span>
                  <OpenBoard storeId={o.storeId} />
                </Line>
              ))}
            </Section>
          )}
          {starting.length > 0 && (
            <Section
              id="start"
              icon="pot"
              tone="bg-warning-soft"
              title={words.start.title(starting.length)}
              more={starting.length - SHOWN}
              footer={first === 'start' && soundNote}
            >
              {starting.slice(0, SHOWN).map((o) => (
                <Line
                  key={o.orderId}
                  testId={`start-alert-${o.orderId}`}
                  number={o.orderNumber}
                  storeName={o.storeName}
                >
                  <span className="ws-body-sm">{windowText(words, o.deliveryWindow, locale)}</span>
                  <span className="ws-body-sm font-semibold">
                    {words.startBy(onStoreClock(o.startBy, o.deliveryWindow, locale))}
                  </span>
                  <OpenBoard storeId={o.storeId} onClick={() => refresh(ordersKey(o.storeId))} />
                </Line>
              ))}
            </Section>
          )}
        </div>
      )}
    </>
  );
}

function Announcement({ testId, children }: { testId: string; children: ReactNode }) {
  return (
    <p aria-live="assertive" aria-atomic="true" data-testid={testId} className="sr-only">
      {children}
    </p>
  );
}

function Section({
  id,
  icon,
  tone,
  title,
  more,
  footer,
  children,
}: {
  id: 'waiting' | 'start' | 'cancelled';
  icon: IconName;
  tone: string;
  title: string;
  more: number;
  footer: ReactNode;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <section
      aria-labelledby={`${id}-orders-title`}
      data-testid={`${id}-alert`}
      className={`border-b border-border px-4 py-3 sm:px-6 ${tone}`}
    >
      <div className="mx-auto max-w-6xl space-y-2">
        <h2 id={`${id}-orders-title`} className="ws-title flex items-center gap-2">
          <Icon name={icon} />
          {title}
        </h2>
        <ul className="space-y-1">{children}</ul>
        {more > 0 && <p className="ws-body-sm">{t.waiting.more(more)}</p>}
        {footer}
      </div>
    </section>
  );
}

function Line({
  testId,
  number,
  storeName,
  children,
}: {
  testId: string;
  number: string;
  storeName: string;
  children: ReactNode;
}) {
  const t = useT();
  return (
    <li data-testid={testId} className="flex flex-wrap items-center gap-x-4 gap-y-1">
      <span className="font-semibold tabular-nums">
        {t.waiting.order} <bdi dir="ltr">{orderRef(number)}</bdi>
      </span>
      <bdi className="ws-body-sm">{storeName}</bdi>
      {children}
    </li>
  );
}

function OpenBoard({ storeId, onClick }: { storeId: string; onClick?: () => void }) {
  const t = useT();
  return (
    <Link to="/stores/$storeId/orders" params={{ storeId }} className="link" onClick={onClick}>
      {t.waiting.open}
    </Link>
  );
}
