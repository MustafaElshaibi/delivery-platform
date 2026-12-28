/**
 * Realtime routing (T-RT-002, docs/realtime-events.md). Pure: which socket event goes to which
 * rooms for an outbox event. Payloads are minimal and carry no personal data; clients refetch
 * details over REST, and use `version` (orders) to ignore stale updates.
 */

export const rooms = {
  user: (userId: string) => `user:${userId}`,
  session: (sessionId: string) => `session:${sessionId}`,
  store: (storeId: string) => `store:${storeId}`,
} as const;

/** Server-to-client event names (stable contract). */
export const RealtimeEvent = {
  orderCreated: 'order.created',
  orderStatusChanged: 'order.status_changed',
  offerCreated: 'delivery.offer_created',
  deliveryAssigned: 'delivery.assigned',
  deliveryStatusChanged: 'delivery.status_changed',
  notificationCreated: 'notification.created',
  /** Not from the outbox: sent by the courier's location report, never stored. */
  locationUpdated: 'delivery.location_updated',
  /** A new message between customer and courier, or one was seen. Ids only: refetch. */
  messagesChanged: 'delivery.messages_changed',
} as const;

/** The outbox event, as the worker receives it. */
export interface SourceEvent {
  eventType: string;
  aggregateVersion: string | null;
  payload: Record<string, unknown>;
  occurredAt: string;
}

/** Who an order concerns, looked up when the event does not name them. */
export interface OrderParties {
  customerId: string;
  storeId: string;
}

export type RealtimeAction =
  | { kind: 'emit'; rooms: string[]; event: string; payload: Record<string, unknown> }
  | { kind: 'disconnect'; rooms: string[] }
  | { kind: 'leave'; rooms: string[]; leave: string[] };

/** Order statuses whose changes the outbox reports as `order.<status>`. */
export const ORDER_STATUS_EVENTS = [
  'accepted',
  'rejected',
  'cancelled',
  'expired',
  'preparing',
  'ready',
  'completed',
  'fulfillment_failed',
] as const;

/** Delivery transitions the outbox reports as `delivery.<status>` with `from`/`to`. */
export const DELIVERY_STATUS_EVENTS = [
  'at_store',
  'picked_up',
  'en_route',
  'delivered',
  'failed',
  'searching',
  // Staff cancelled the order before pickup (D-007): the courier holding it is released.
  'cancelled',
] as const;

/** Every outbox event type the realtime fan-out listens to. */
export const REALTIME_SOURCE_EVENTS = [
  'order.placed',
  'order.revised',
  'order.amendment_requested',
  ...ORDER_STATUS_EVENTS.map((s) => `order.${s}`),
  'delivery.offered',
  'delivery.assigned',
  'delivery.custody_transferred',
  'delivery.message_sent',
  ...DELIVERY_STATUS_EVENTS.map((s) => `delivery.${s}`),
  'identity.sessions_revoked',
  'identity.user_suspended',
  'merchant.member_removed',
  'notification.created',
] as const;

/** The order an event concerns, when its routing needs the order's customer. */
export function orderIdOf(e: SourceEvent): string | null {
  if (e.eventType.startsWith('order.') || e.eventType.startsWith('delivery.')) {
    const id = e.payload['orderId'];
    return typeof id === 'string' && e.eventType !== 'delivery.offered' ? id : null;
  }
  return null;
}

function text(e: SourceEvent, key: string): string | null {
  const v = e.payload[key];
  return typeof v === 'string' ? v : null;
}

/**
 * What to do for one outbox event. [parties] is the order's customer and store when the event
 * concerns an order (null when unknown: the event then reaches whoever it names directly).
 */
export function route(e: SourceEvent, parties: OrderParties | null): RealtimeAction[] {
  const at = e.occurredAt;
  // A removed member's open sockets leave that merchant's store rooms (T-SEC-001). The session
  // is only revoked when no membership is left, so this cannot wait for a reconnect.
  if (e.eventType === 'merchant.member_removed') {
    const userId = text(e, 'userId');
    const ids = e.payload['storeIds'];
    const left = Array.isArray(ids) ? ids.filter((id) => typeof id === 'string') : [];
    return userId && left.length
      ? [{ kind: 'leave', rooms: [rooms.user(userId)], leave: left.map(rooms.store) }]
      : [];
  }
  /** The order's store room and customer room, as far as they are known. */
  const orderParties = (named: string | null): string[] => {
    const storeId = named ?? parties?.storeId ?? null;
    return [
      ...(storeId ? [rooms.store(storeId)] : []),
      ...(parties ? [rooms.user(parties.customerId)] : []),
    ];
  };

  if (e.eventType === 'order.placed') {
    const orderId = text(e, 'orderId');
    const storeId = text(e, 'storeId') ?? parties?.storeId ?? null;
    if (!orderId || !storeId) return [];
    return [
      {
        kind: 'emit',
        rooms: [rooms.store(storeId)],
        event: RealtimeEvent.orderCreated,
        payload: { orderId, storeId, occurredAt: at },
      },
      ...(parties
        ? [
            {
              kind: 'emit' as const,
              rooms: [rooms.user(parties.customerId)],
              event: RealtimeEvent.orderStatusChanged,
              payload: { orderId, status: 'PLACED', version: e.aggregateVersion, occurredAt: at },
            },
          ]
        : []),
    ];
  }

  if (e.eventType.startsWith('order.')) {
    const orderId = text(e, 'orderId');
    const status = text(e, 'to');
    const target = orderParties(text(e, 'storeId'));
    if (!orderId || !status || !target.length) return [];
    return [
      {
        kind: 'emit',
        rooms: target,
        event: RealtimeEvent.orderStatusChanged,
        payload: {
          orderId,
          status,
          version: e.aggregateVersion,
          reasonCode: text(e, 'reasonCode'),
          occurredAt: at,
        },
      },
    ];
  }

  if (e.eventType === 'delivery.offered') {
    const courierId = text(e, 'courierId');
    const offerId = text(e, 'offerId');
    const deliveryId = text(e, 'deliveryId');
    if (!courierId || !offerId || !deliveryId) return [];
    return [
      {
        kind: 'emit',
        rooms: [rooms.user(courierId)],
        event: RealtimeEvent.offerCreated,
        payload: { offerId, deliveryId, expiresAt: text(e, 'expiresAt'), occurredAt: at },
      },
    ];
  }

  if (e.eventType === 'delivery.message_sent') {
    const deliveryId = text(e, 'deliveryId');
    const orderId = text(e, 'orderId');
    const courierId = text(e, 'courierId');
    if (!deliveryId || !orderId || !courierId) return [];
    return [
      {
        kind: 'emit',
        // Never the store: the conversation is between the two of them.
        rooms: [rooms.user(courierId), ...(parties ? [rooms.user(parties.customerId)] : [])],
        event: RealtimeEvent.messagesChanged,
        payload: { deliveryId, orderId },
      },
    ];
  }

  if (e.eventType.startsWith('delivery.')) {
    const deliveryId = text(e, 'deliveryId');
    const orderId = text(e, 'orderId');
    const courierId = text(e, 'courierId');
    const status = e.eventType === 'delivery.assigned' ? 'ASSIGNED' : text(e, 'to');
    if (!deliveryId || !status) return [];
    const actions: RealtimeAction[] = [];
    // A transfer after pickup keeps the status; the new courier is told it is theirs and the
    // previous one that it changed.
    const transferred = e.eventType === 'delivery.custody_transferred';
    const fromCourierId = transferred ? text(e, 'fromCourierId') : null;
    if ((e.eventType === 'delivery.assigned' || transferred) && courierId) {
      actions.push({
        kind: 'emit',
        rooms: [rooms.user(courierId)],
        event: RealtimeEvent.deliveryAssigned,
        payload: { deliveryId, occurredAt: at },
      });
    }
    const target = [
      ...orderParties(null),
      // The courier's other devices follow their own delivery's progress.
      ...(courierId && e.eventType !== 'delivery.assigned' ? [rooms.user(courierId)] : []),
      ...(fromCourierId ? [rooms.user(fromCourierId)] : []),
    ];
    if (target.length) {
      actions.push({
        kind: 'emit',
        rooms: target,
        event: RealtimeEvent.deliveryStatusChanged,
        payload: { deliveryId, orderId, status, occurredAt: at },
      });
    }
    return actions;
  }

  if (e.eventType === 'identity.sessions_revoked') {
    const ids = e.payload['sessionIds'];
    const sessions = Array.isArray(ids)
      ? ids.filter((s): s is string => typeof s === 'string')
      : [];
    return sessions.length ? [{ kind: 'disconnect', rooms: sessions.map(rooms.session) }] : [];
  }

  // A new in-app notification (T-NOTIFY-001): the account's sockets learn of it; each app keeps
  // the ones for its own application (`app`) and refetches its list.
  if (e.eventType === 'notification.created') {
    const userId = text(e, 'userId');
    const notificationId = text(e, 'notificationId');
    const app = text(e, 'app');
    if (!userId || !notificationId || !app) return [];
    return [
      {
        kind: 'emit',
        rooms: [rooms.user(userId)],
        event: RealtimeEvent.notificationCreated,
        payload: { notificationId, app, type: text(e, 'type'), occurredAt: at },
      },
    ];
  }

  if (e.eventType === 'identity.user_suspended') {
    const userId = text(e, 'userId');
    return userId ? [{ kind: 'disconnect', rooms: [rooms.user(userId)] }] : [];
  }

  return [];
}
