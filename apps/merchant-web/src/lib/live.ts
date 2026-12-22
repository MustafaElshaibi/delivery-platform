import { useServerFn } from '@tanstack/react-start';
import { useEffect, useRef, useState } from 'react';
import { getRealtimeTicket } from '../server/realtime.functions';

/** Where the realtime connection stands, for the page's indicator. */
export type LiveStatus = 'connecting' | 'live' | 'offline';

/** Server-to-client events the board listens to (docs/realtime-events.md). */
export type LiveEvent =
  'order.created' | 'order.status_changed' | 'delivery.status_changed' | 'notification.created';

const EVENTS: LiveEvent[] = [
  'order.created',
  'order.status_changed',
  'delivery.status_changed',
  'notification.created',
];

/**
 * Live updates for the signed-in member (T-RT-001/002). Opens one Socket.IO connection in the
 * browser with a one-time ticket from the BFF (a new ticket on every reconnect), and calls
 * [onEvent] for each event. Events only say that something changed: the page refetches over the
 * API, so a missed event costs nothing but time, and polling stays as the safety net.
 *
 * The server puts the socket in the rooms of the member's branches; nothing here chooses rooms.
 */
export function useLive(onEvent: (event: LiveEvent, payload: unknown) => void): LiveStatus {
  const ticketFn = useServerFn(getRealtimeTicket);
  const [status, setStatus] = useState<LiveStatus>('connecting');
  const handler = useRef(onEvent);
  handler.current = onEvent;

  useEffect(() => {
    let closed = false;
    let disconnect: (() => void) | undefined;

    void (async () => {
      // Loaded in the browser only: the server render never opens a socket.
      const { io } = await import('socket.io-client');
      const first = await ticketFn().catch(() => null);
      if (closed || !first?.ok) {
        if (!closed) setStatus('offline');
        return;
      }
      const socket = io(first.value.url, {
        path: first.value.path,
        transports: ['websocket'],
        // Called on the first connect and on every reconnect: a ticket works only once.
        auth: (cb) => {
          void ticketFn()
            .then((t) => cb(t.ok ? { ticket: t.value.ticket } : {}))
            .catch(() => cb({}));
        },
        reconnectionDelay: 1000,
        reconnectionDelayMax: 15_000,
      });
      socket.on('ready', () => setStatus('live'));
      socket.on('disconnect', () => setStatus('connecting'));
      socket.on('connect_error', () => setStatus('offline'));
      for (const event of EVENTS) {
        socket.on(event, (payload: unknown) => handler.current(event, payload));
      }
      disconnect = () => socket.disconnect();
      if (closed) disconnect();
    })();

    return () => {
      closed = true;
      disconnect?.();
    };
  }, [ticketFn]);

  return status;
}
