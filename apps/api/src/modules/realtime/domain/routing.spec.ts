import {
  orderIdOf,
  REALTIME_SOURCE_EVENTS,
  type RealtimeAction,
  route,
  type SourceEvent,
} from './routing.js';

const at = '2026-11-27T10:00:00.000Z';
const parties = { customerId: 'cust-1', storeId: 'store-1' };
const ev = (
  eventType: string,
  payload: Record<string, unknown>,
  version: string | null = '3',
): SourceEvent => ({
  eventType,
  aggregateVersion: version,
  payload,
  occurredAt: at,
});
const emits = (actions: RealtimeAction[]) =>
  actions.map((a) => (a.kind === 'emit' ? [a.event, a.rooms.slice().sort()] : [a.kind, a.rooms]));

describe('realtime routing', () => {
  it('a message reaches the customer and the courier, never the store', () => {
    const payload = { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1', author: 'CUSTOMER' };
    expect(route(ev('delivery.message_sent', payload), parties)).toEqual([
      {
        kind: 'emit',
        rooms: ['user:cour-1', `user:${parties.customerId}`],
        event: 'delivery.messages_changed',
        payload: { deliveryId: 'd1', orderId: 'o1' },
      },
    ]);
  });

  it('a placed order: order.created to the store, PLACED to the customer', () => {
    const actions = route(ev('order.placed', { orderId: 'o1', storeId: 'store-1' }), parties);
    expect(emits(actions)).toEqual([
      ['order.created', ['store:store-1']],
      ['order.status_changed', ['user:cust-1']],
    ]);
    expect(actions[0]).toMatchObject({
      payload: { orderId: 'o1', storeId: 'store-1', occurredAt: at },
    });
    expect(actions[1]).toMatchObject({
      payload: { orderId: 'o1', status: 'PLACED', version: '3' },
    });
  });

  it('a status change reaches the store and the customer with the version', () => {
    const actions = route(
      ev(
        'order.ready',
        { orderId: 'o1', storeId: 'store-1', from: 'PREPARING', to: 'READY', reasonCode: null },
        '7',
      ),
      parties,
    );
    expect(emits(actions)).toEqual([['order.status_changed', ['store:store-1', 'user:cust-1']]]);
    expect(actions[0]).toMatchObject({
      payload: { status: 'READY', version: '7', reasonCode: null },
    });
  });

  it('an offer reaches only the offered courier, without customer details', () => {
    const actions = route(
      ev('delivery.offered', {
        deliveryId: 'd1',
        offerId: 'f1',
        courierId: 'cour-1',
        expiresAt: at,
      }),
      null,
    );
    expect(emits(actions)).toEqual([['delivery.offer_created', ['user:cour-1']]]);
    expect(actions[0]).toMatchObject({
      payload: { offerId: 'f1', deliveryId: 'd1', expiresAt: at },
    });
    expect(JSON.stringify(actions)).not.toMatch(/cust-1|phone|address/);
  });

  it('assignment: the courier is told, the store and customer see ASSIGNED', () => {
    const actions = route(
      ev('delivery.assigned', { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1' }),
      parties,
    );
    expect(emits(actions)).toEqual([
      ['delivery.assigned', ['user:cour-1']],
      ['delivery.status_changed', ['store:store-1', 'user:cust-1']],
    ]);
  });

  it('courier steps reach the store, the customer and the courier', () => {
    const actions = route(
      ev('delivery.picked_up', {
        deliveryId: 'd1',
        orderId: 'o1',
        from: 'AT_STORE',
        to: 'PICKED_UP',
        courierId: 'cour-1',
      }),
      parties,
    );
    expect(emits(actions)).toEqual([
      ['delivery.status_changed', ['store:store-1', 'user:cour-1', 'user:cust-1']],
    ]);
    expect(actions[0]).toMatchObject({ payload: { status: 'PICKED_UP', orderId: 'o1' } });
  });

  it('revoked sessions and suspended accounts are disconnected', () => {
    expect(
      emits(
        route(ev('identity.sessions_revoked', { userId: 'u1', sessionIds: ['s1', 's2'] }), null),
      ),
    ).toEqual([['disconnect', ['session:s1', 'session:s2']]]);
    expect(emits(route(ev('identity.user_suspended', { userId: 'u1' }), null))).toEqual([
      ['disconnect', ['user:u1']],
    ]);
  });

  it("a removed member's sockets leave that merchant's store rooms", () => {
    expect(
      route(ev('merchant.member_removed', { userId: 'u1', storeIds: ['s1', 's2'] }), null),
    ).toEqual([{ kind: 'leave', rooms: ['user:u1'], leave: ['store:s1', 'store:s2'] }]);
  });

  it('malformed or unknown events produce nothing', () => {
    expect(route(ev('order.ready', { storeId: 'store-1' }), parties)).toEqual([]);
    expect(route(ev('delivery.offered', { deliveryId: 'd1' }), null)).toEqual([]);
    expect(route(ev('identity.sessions_revoked', { sessionIds: 'nope' }), null)).toEqual([]);
    expect(route(ev('ledger.posted', { orderId: 'o1' }), parties)).toEqual([]);
  });

  it('the order is looked up for order and delivery events, never for offers', () => {
    expect(orderIdOf(ev('order.ready', { orderId: 'o1' }))).toBe('o1');
    expect(orderIdOf(ev('delivery.en_route', { orderId: 'o1' }))).toBe('o1');
    expect(orderIdOf(ev('delivery.offered', { orderId: 'o1' }))).toBeNull();
    expect(orderIdOf(ev('identity.user_suspended', { userId: 'u1' }))).toBeNull();
  });

  it('a cancelled delivery reaches the store, the customer and the released courier', () => {
    const actions = route(
      ev('delivery.cancelled', {
        deliveryId: 'd1',
        orderId: 'o1',
        from: 'AT_STORE',
        to: 'CANCELLED',
        courierId: 'cour-1',
      }),
      parties,
    );
    expect(emits(actions)).toEqual([
      ['delivery.status_changed', ['store:store-1', 'user:cour-1', 'user:cust-1']],
    ]);
    expect(actions[0]).toMatchObject({ payload: { status: 'CANCELLED', orderId: 'o1' } });
    expect(REALTIME_SOURCE_EVENTS).toContain('delivery.cancelled');
  });

  it.each(['order.amendment_requested', 'order.revised'])(
    '%s reaches the customer as a status change, so an open order reads again',
    (type) => {
      const actions = route(ev(type, { orderId: 'o1', storeId: 'store-1', to: 'PLACED' }), parties);
      expect(emits(actions)).toEqual([['order.status_changed', ['store:store-1', 'user:cust-1']]]);
      expect(actions[0]).toMatchObject({ payload: { orderId: 'o1', status: 'PLACED' } });
      expect(REALTIME_SOURCE_EVENTS).toContain(type);
    },
  );

  it('listens to every order status and courier step the outbox reports', () => {
    expect(REALTIME_SOURCE_EVENTS).toEqual(
      expect.arrayContaining([
        'order.placed',
        'order.cancelled',
        'order.revised',
        'order.completed',
        'delivery.delivered',
        'delivery.searching',
      ]),
    );
    expect(new Set(REALTIME_SOURCE_EVENTS).size).toBe(REALTIME_SOURCE_EVENTS.length);
  });
  it('a new notification reaches the account only, with its app and no content', () => {
    const actions = route(
      ev('notification.created', {
        notificationId: 'n1',
        userId: 'u1',
        app: 'CUSTOMER_APP',
        type: 'ORDER_ACCEPTED',
      }),
      null,
    );
    expect(actions).toEqual([
      {
        kind: 'emit',
        rooms: ['user:u1'],
        event: 'notification.created',
        payload: {
          notificationId: 'n1',
          app: 'CUSTOMER_APP',
          type: 'ORDER_ACCEPTED',
          occurredAt: at,
        },
      },
    ]);
    expect(
      route(ev('notification.created', { notificationId: 'n1', app: 'CUSTOMER_APP' }), null),
    ).toEqual([]);
  });
});
