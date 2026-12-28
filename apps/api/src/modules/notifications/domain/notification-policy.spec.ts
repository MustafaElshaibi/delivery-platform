import { NOTIFICATION_SOURCE_EVENTS, plan } from './notification-policy.js';

const parties = { customerId: 'cust-1' };
const ev = (eventType: string, payload: Record<string, unknown>) => ({ eventType, payload });

describe('notification policy', () => {
  it.each([
    ['order.accepted', 'ORDER_ACCEPTED'],
    ['order.rejected', 'ORDER_REJECTED'],
    ['order.expired', 'ORDER_EXPIRED'],
    ['order.cancelled', 'ORDER_CANCELLED'],
    ['order.revised', 'ORDER_REVISED'],
    ['order.amendment_requested', 'ORDER_AMENDMENT_REQUESTED'],
    ['order.completed', 'ORDER_DELIVERED'],
    ['order.fulfillment_failed', 'ORDER_NOT_DELIVERED'],
    ['delivery.picked_up', 'ORDER_ON_THE_WAY'],
  ])('%s tells the customer in the customer app (%s)', (eventType, type) => {
    const planned = plan(ev(eventType, { orderId: 'o1', storeId: 's1', to: 'X' }), parties);
    expect(planned).toEqual([
      { userId: 'cust-1', app: 'CUSTOMER_APP', type, data: { orderId: 'o1' } },
    ]);
  });

  it('an unanswered order tells the members who may answer it, in the merchant portal', () => {
    const due = ev('order.acceptance_reminder_due', { orderId: 'o1', storeId: 's1' });
    const data = { orderId: 'o1', storeId: 's1' };
    expect(plan(due, parties, null, ['owner', 'staff'])).toEqual([
      { userId: 'owner', app: 'MERCHANT_WEB', type: 'ORDER_AWAITING_ANSWER', data },
      { userId: 'staff', app: 'MERCHANT_WEB', type: 'ORDER_AWAITING_ANSWER', data },
    ]);
    // The order no longer waits (or nobody may answer): nothing is recorded.
    expect(plan(due, parties)).toEqual([]);
  });

  it('carries the reason code, and nothing else from the payload', () => {
    const [n] = plan(
      ev('order.rejected', {
        orderId: 'o1',
        storeId: 's1',
        reasonCode: 'OUT_OF_STOCK',
        courierPhone: '+967770000000',
      }),
      parties,
    );
    expect(n?.data).toEqual({ orderId: 'o1', reasonCode: 'OUT_OF_STOCK' });
  });

  it("the customer's own cancellation notifies nobody", () => {
    expect(
      plan(ev('order.cancelled', { orderId: 'o1', reasonCode: 'CUSTOMER_REQUEST' }), parties),
    ).toEqual([]);
  });

  it('nothing without the order or its customer', () => {
    expect(plan(ev('order.accepted', { orderId: 'o1' }), null)).toEqual([]);
    expect(plan(ev('order.accepted', {}), parties)).toEqual([]);
    expect(plan(ev('delivery.picked_up', { deliveryId: 'd1' }), parties)).toEqual([]);
  });

  it('a courier hears of an assignment made by Operations, not of an offer they accepted', () => {
    const manual = { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1', manual: true };
    expect(plan(ev('delivery.assigned', manual), parties)).toEqual([
      {
        userId: 'cour-1',
        app: 'COURIER_APP',
        type: 'DELIVERY_ASSIGNED',
        data: { deliveryId: 'd1' },
      },
    ]);
    expect(plan(ev('delivery.assigned', { ...manual, manual: false }), parties)).toEqual([]);
  });

  it('the courier hears when support confirmed the handover (D-025)', () => {
    const confirmed = { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1', method: 'SUPPORT' };
    expect(plan(ev('delivery.handover_confirmed', confirmed), parties)).toEqual([
      {
        userId: 'cour-1',
        app: 'COURIER_APP',
        type: 'DELIVERY_HANDOVER_CONFIRMED',
        data: { deliveryId: 'd1' },
      },
    ]);
    expect(
      plan(ev('delivery.handover_confirmed', { ...confirmed, courierId: null }), parties),
    ).toEqual([]);
  });

  it('a message notifies the other side once until it is seen (T-DELIVERY-015)', () => {
    const sent = { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1', firstUnread: true };
    const planned = (payload: object) =>
      plan(ev('delivery.message_sent', { ...sent, ...payload }), parties);
    expect(planned({ author: 'CUSTOMER' })).toEqual([
      {
        userId: 'cour-1',
        app: 'COURIER_APP',
        type: 'DELIVERY_CUSTOMER_MESSAGE',
        data: { deliveryId: 'd1' },
      },
    ]);
    expect(planned({ author: 'COURIER' })).toEqual([
      {
        userId: parties.customerId,
        app: 'CUSTOMER_APP',
        type: 'DELIVERY_COURIER_MESSAGE',
        data: { orderId: 'o1' },
      },
    ]);
    expect(planned({ author: 'COURIER', firstUnread: false })).toEqual([]);
  });

  it('a courier holding a cancelled delivery is told; an unassigned one notifies nobody', () => {
    const cancelled = { deliveryId: 'd1', orderId: 'o1', courierId: 'cour-1', to: 'CANCELLED' };
    expect(plan(ev('delivery.cancelled', cancelled), parties)).toEqual([
      {
        userId: 'cour-1',
        app: 'COURIER_APP',
        type: 'DELIVERY_CANCELLED',
        data: { deliveryId: 'd1' },
      },
    ]);
    expect(plan(ev('delivery.cancelled', { ...cancelled, courierId: null }), parties)).toEqual([]);
  });

  it('other events notify nobody; every source event is listed once', () => {
    expect(plan(ev('order.preparing', { orderId: 'o1' }), parties)).toEqual([]);
    expect(plan(ev('delivery.en_route', { orderId: 'o1' }), parties)).toEqual([]);
    expect(new Set(NOTIFICATION_SOURCE_EVENTS).size).toBe(NOTIFICATION_SOURCE_EVENTS.length);
  });

  it.each([
    ['approve', 'COURIER_APPLICATION_APPROVED'],
    ['reject', 'COURIER_APPLICATION_REJECTED'],
    ['suspend', 'COURIER_SUSPENDED'],
    ['reinstate', 'COURIER_REINSTATED'],
  ])('a courier %s decision tells the applicant in the customer app (%s)', (decision, type) => {
    const planned = plan(
      ev('courier.decided', { courierId: 'c1', decision, reason: 'internal note' }),
      null,
    );
    expect(planned).toEqual([{ userId: 'c1', app: 'CUSTOMER_APP', type, data: {} }]);
  });

  it('ignores a courier decision it does not know', () => {
    expect(plan(ev('courier.decided', { courierId: 'c1', decision: 'other' }), null)).toEqual([]);
  });
});

describe('cash hand-in notice (T-SETTLEMENT-009)', () => {
  it('asks the courier in the courier app, without any amount', () => {
    expect(
      plan(
        {
          eventType: 'payment.cash_handed_in',
          payload: { handoverId: 'h1', courierId: 'c1', amountMinor: '5000' },
        },
        null,
      ),
    ).toEqual([
      {
        userId: 'c1',
        app: 'COURIER_APP',
        type: 'CASH_HAND_IN_TO_CONFIRM',
        data: { handoverId: 'h1' },
      },
    ]);
  });
});

describe('an accepted later order is cancelled (D-134, D-140)', () => {
  const cancelled = (over: Record<string, unknown> = {}) =>
    ev('order.cancelled', {
      orderId: 'o1',
      storeId: 's1',
      from: 'ACCEPTED',
      reasonCode: 'CUSTOMER_REQUEST',
      ...over,
    });
  const later = { customerId: 'c1', later: true };

  it('tells the members who handle the store’s orders, in the portal only', () => {
    expect(plan(cancelled(), later, null, ['owner', 'staff'])).toEqual(
      ['owner', 'staff'].map((userId) => ({
        userId,
        app: 'MERCHANT_WEB',
        type: 'ORDER_CANCELLED_BY_CUSTOMER',
        data: { orderId: 'o1', storeId: 's1' },
      })),
    );
  });

  it('support cancels: the store and the customer are told, also once cooking began (D-140)', () => {
    for (const from of ['ACCEPTED', 'PREPARING', 'READY']) {
      const reasonCode = 'STORE_CANNOT_FULFIL';
      expect(plan(cancelled({ from, reasonCode }), later, null, ['owner'])).toEqual([
        {
          userId: 'owner',
          app: 'MERCHANT_WEB',
          type: 'ORDER_CANCELLED_BY_SUPPORT',
          data: { orderId: 'o1', storeId: 's1' },
        },
        {
          userId: 'c1',
          app: 'CUSTOMER_APP',
          type: 'ORDER_CANCELLED',
          data: { orderId: 'o1', reasonCode },
        },
      ]);
    }
  });

  it('tells the store nothing before acceptance, or for an order for now', () => {
    const now = { customerId: 'c1', later: false };
    const reasonCode = 'OTHER';
    const types = (source: ReturnType<typeof cancelled>, parties: typeof later) =>
      plan(source, parties, null, ['owner']).map((n) => n.type);
    expect(types(cancelled({ from: 'PLACED' }), later)).toEqual([]);
    expect(types(cancelled({ from: 'PLACED', reasonCode }), later)).toEqual(['ORDER_CANCELLED']);
    expect(types(cancelled(), now)).toEqual([]);
    expect(types(cancelled({ reasonCode }), now)).toEqual(['ORDER_CANCELLED']);
  });
});
