import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useEffect, useState } from 'react';
import { useT } from '../i18n/i18n';
import { waitingKey } from '../lib/branch';
import { playReminder, setSoundEnabled, useAudioUnlock, useSoundEnabled } from '../lib/chime';
import { useLive } from '../lib/live';
import { orderRef } from '../lib/order-ref';
import { listWaitingOrders } from '../server/orders.functions';
import { Icon } from './icon';
import { Button } from './ui';

/** How often the reminder sounds while an order waits. */
const RING_MS = 15_000;
const REFRESH_MS = 5000;
/** While live, polling only guards against a missed event. */
const LIVE_REFRESH_MS = 10_000;
const SHOWN = 3;

/**
 * The reminder to the store (T-ORDER-016, D-006): on every page of the portal, the orders of the
 * member's branches whose reminder time has passed, with the time left, until each is answered or
 * expires. It sounds again every few seconds. The API decides which orders the member may see.
 *
 * It does not depend on the live connection: it polls (also in a background tab), and counts the
 * seconds itself from the API's numbers, so it appears on time between two reads and stays while
 * a read fails.
 */
export function WaitingOrdersAlert() {
  const t = useT();
  const listFn = useServerFn(listWaitingOrders);
  const queryClient = useQueryClient();
  const live = useLive((event) => {
    if (event !== 'delivery.status_changed') {
      void queryClient.invalidateQueries({ queryKey: waitingKey });
    }
  });
  const query = useQuery({
    queryKey: waitingKey,
    queryFn: async () => {
      const result = await listFn();
      // Thrown, so that the last answer (and the alert) stays through a failed read.
      if (!result.ok) throw new Error(result.error.code);
      return result.value;
    },
    refetchInterval: live === 'live' ? LIVE_REFRESH_MS : REFRESH_MS,
    refetchIntervalInBackground: true,
  });

  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, []);
  const elapsed = Math.max(0, Math.floor((now - query.dataUpdatedAt) / 1000));
  const due = (query.data ?? [])
    .filter((o) => o.secondsToReminder - elapsed <= 0 && o.secondsToAccept - elapsed > 0)
    .map((o) => ({ ...o, left: o.secondsToAccept - elapsed }))
    .sort((a, b) => a.left - b.left);

  const sound = useSoundEnabled();
  const audio = useAudioUnlock(sound && due.length > 0);
  // Changes when an order joins or leaves, not every second: it rings at once for a new one.
  const ringing = sound && audio === 'ready' ? due.map((o) => o.orderId).join() : '';
  useEffect(() => {
    if (!ringing) return;
    playReminder();
    const timer = setInterval(playReminder, RING_MS);
    return () => clearInterval(timer);
  }, [ringing]);

  return (
    <>
      {/* Read out once when an order appears, not at every tick of its clock. */}
      <p
        aria-live="assertive"
        aria-atomic="true"
        data-testid="waiting-announcement"
        className="sr-only"
      >
        {due.length > 0 &&
          `${t.waiting.title(due.length)}: ${due.map((o) => orderRef(o.orderNumber)).join(' ')}`}
      </p>
      {due.length > 0 && (
        <section
          aria-labelledby="waiting-orders-title"
          data-testid="waiting-alert"
          className="sticky top-16 z-10 border-b border-border bg-warning-soft px-4 py-3 sm:px-6"
        >
          <div className="mx-auto max-w-6xl space-y-2">
            <h2 id="waiting-orders-title" className="ws-title flex items-center gap-2">
              <Icon name="clock" />
              {t.waiting.title(due.length)}
            </h2>
            <ul className="space-y-1">
              {due.slice(0, SHOWN).map((o) => (
                <li
                  key={o.orderId}
                  data-testid={`waiting-alert-${o.orderId}`}
                  className="flex flex-wrap items-center gap-x-4 gap-y-1"
                >
                  <span className="font-semibold tabular-nums">
                    {t.waiting.order} <bdi dir="ltr">{orderRef(o.orderNumber)}</bdi>
                  </span>
                  <bdi className="ws-body-sm">{o.storeName}</bdi>
                  <span className="ws-body-sm font-semibold tabular-nums">
                    {t.orders.leftToAccept(
                      `${Math.floor(o.left / 60)}:${String(o.left % 60).padStart(2, '0')}`,
                    )}
                  </span>
                  <Link
                    to="/stores/$storeId/orders"
                    params={{ storeId: o.storeId }}
                    className="link"
                  >
                    {t.waiting.open}
                  </Link>
                </li>
              ))}
            </ul>
            {due.length > SHOWN && (
              <p className="ws-body-sm">{t.waiting.more(due.length - SHOWN)}</p>
            )}
            {(!sound || audio === 'blocked') && (
              <p className="ws-body-sm flex flex-wrap items-center gap-3">
                <span>{sound ? t.waiting.soundBlocked : t.waiting.soundOff}</span>
                {/* Any click unlocks a blocked sound; the button is where to click. */}
                <Button variant="soft" size="sm" onClick={() => setSoundEnabled(true)}>
                  {t.waiting.enableSound}
                </Button>
              </p>
            )}
          </div>
        </section>
      )}
    </>
  );
}
