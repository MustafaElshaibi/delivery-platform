import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { type Auth, CRATER } from '../helpers/marketplace.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

const VALUE = 'customer.cash_value_limit';
const FREQUENCY = 'customer.cash_frequency_limit';
/** 1 × 1,200.00 + 500.00 delivery (YER, cash rounding 100). */
const ONE = 170_000;
const yer = (amount: number) => ({ amountMinor: String(amount), currency: 'YER' });

/**
 * T-ORDER-010 (D-021): the optional value and frequency limits for cash orders, through the real
 * API on PostgreSQL. Every limit is a test fixture; none is an approved amount.
 */
describe('Cash order value and frequency limits (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let w: OnlineWorld;
  let finance: Auth;
  let ops: Auth;
  const http = () => w.world.http();

  type Customer = Awaited<ReturnType<OnlineWorld['world']['customer']>>;

  const path = (key: string, scope: string, subjectId?: string) =>
    `/api/v1/admin/policies/${key}/scopes/${scope}${subjectId ? `?subjectId=${subjectId}` : ''}`;

  const put = async (auth: Auth, key: string, value: object | null, scope = 'MARKET') => {
    const url = path(key, scope, scope === 'PLATFORM' ? undefined : w.geo.marketId);
    const current = await http().get(url).set(auth);
    return http()
      .put(url)
      .set(auth)
      .send({
        value,
        reason: 'Integration test limit',
        expectedRevision: current.body.data?.revision ?? 0,
      });
  };
  const setValue = async (value: object | null) =>
    expect((await put(finance, VALUE, value)).status).toBe(200);
  const setFrequency = async (value: object | null) =>
    expect((await put(ops, FREQUENCY, value)).status).toBe(200);

  /** Cart + address; the cash quote response. */
  const quote = async (c: Customer, quantity = 1) => {
    // A cart adds to what it holds: start empty so the total is the one the test means.
    await http().delete('/api/v1/cart').set(c.auth).expect(200);
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: w.shop.storeId, productId: w.productId, quantity })
      .expect(201);
    const addressId = await w.address(c);
    const res = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' });
    return { addressId, res };
  };

  const place = (c: Customer, q: Awaited<ReturnType<typeof quote>>, key = `k-${randomUUID()}`) =>
    http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key)
      .send({ quoteId: q.res.body.data.quoteId, addressId: q.addressId, paymentMethod: 'CASH' });

  const order = async (c: Customer, quantity = 1) => {
    const q = await quote(c, quantity);
    expect([q.res.status, q.res.body.error]).toEqual([201, undefined]);
    return (await place(c, q).expect(201)).body.data.id as string;
  };

  const refusal = (res: { status: number; body: { error?: { code: string } } }) => [
    res.status,
    res.body.error?.code,
  ];
  const VALUE_REFUSED = [422, 'CASH_ORDER_VALUE_LIMIT'];
  const FREQUENCY_REFUSED = [422, 'CASH_ORDER_FREQUENCY_LIMIT'];

  const merchant = (orderId: string, action: string, body: object = {}) =>
    w.order.merchant(w.shop.owner, orderId, action, body).expect(200);

  /** The store takes the order to READY; the courier's part is covered by the delivery suites. */
  const ready = async (orderId: string) => {
    for (const action of ['accept', 'start-preparing', 'ready']) await merchant(orderId, action);
  };
  const end = (orderId: string, status: 'COMPLETED' | 'FULFILLMENT_FAILED') =>
    prisma.order.update({
      where: { id: orderId },
      data: {
        status,
        version: { increment: 1 },
        closedAt: new Date(),
        closedReason: status === 'COMPLETED' ? 'DELIVERED' : 'CUSTOMER_UNREACHABLE',
      },
    });

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    w = await onlineWorld(app);
    finance = w.finance;
    ops = w.ops;
    // Out of the way: the active-order limit is another rule (orders.int-spec).
    await w.order.setPolicy(ops, 'customer.cash_orders', 'MARKET', w.geo.marketId, {
      newActiveOrders: 10,
      establishedActiveOrders: 10,
      establishedAfterCompletedOrders: 1,
      minAccountAgeDays: 0,
    });
  });

  afterAll(async () => {
    await w.cleanup(); // the card route is global: a later file expects none
    await app.close();
  });

  beforeEach(async () => {
    await setValue(null);
    await setFrequency(null);
  });

  it('is off until set: any number and size of cash orders', async () => {
    const c = await w.world.customer();
    await order(c, 5);
    await order(c, 5);
  });

  it('validates the policies: currency, amounts, both frequency fields, scope and permission', async () => {
    const cases: [object, string][] = [
      [{ newMaxPayable: { amountMinor: '100', currency: 'USD' } }, 'POLICY_CURRENCY_MISMATCH'],
      [{ newMaxPayable: yer(0) }, 'POLICY_VALUE_INVALID'],
      [{ newMaxPayable: { amountMinor: '1.5', currency: 'YER' } }, 'POLICY_VALUE_INVALID'],
      [{ establishedMaxPayable: yer(100) }, 'POLICY_VALUE_INVALID'],
      [{ newMaxPayable: yer(200), establishedMaxPayable: yer(100) }, 'POLICY_VALUE_INVALID'],
    ];
    for (const [value, code] of cases) {
      expect(refusal(await put(finance, VALUE, value))).toEqual([400, code]);
    }
    for (const value of [{ maxOrders: 1 }, { windowHours: 24 }, { maxOrders: 0, windowHours: 1 }]) {
      expect(refusal(await put(ops, FREQUENCY, value))).toEqual([400, 'POLICY_VALUE_INVALID']);
    }
    expect((await put(ops, VALUE, { newMaxPayable: yer(1) })).status).toBe(403);
    expect((await put(finance, FREQUENCY, { maxOrders: 1, windowHours: 1 })).status).toBe(403);
    expect(refusal(await put(finance, VALUE, { newMaxPayable: yer(1) }, 'PLATFORM'))).toEqual([
      400,
      'POLICY_SCOPE_NOT_ALLOWED',
    ]);
  });

  it('value: at and below the limit pass, above is refused at quote and at placement', async () => {
    const c = await w.world.customer();
    await setValue({ newMaxPayable: yer(ONE) });
    await order(c); // exactly at the limit
    const over = await quote(c, 2);
    expect(refusal(over.res)).toEqual(VALUE_REFUSED);

    await setValue({ newMaxPayable: yer(ONE + 100) });
    await order(await w.world.customer()); // below

    // Quoted before the limit changed: placement decides on the server's own total.
    await setValue(null);
    const d = await w.world.customer();
    const q = await quote(d);
    await setValue({ newMaxPayable: yer(ONE - 100) });
    const refused = await place(d, q);
    expect(refusal(refused)).toEqual(VALUE_REFUSED);
    expect(refused.body.error.details).toEqual([]); // card payment is off: nothing to offer
    expect(await prisma.order.count({ where: { customerId: d.userId } })).toBe(0);
    expect(q.res.body.data.payableMinor).toBe(String(ONE));
  });

  it('value: established customers have their own limit', async () => {
    const c = await w.world.customer();
    await setValue({ newMaxPayable: yer(ONE), establishedMaxPayable: yer(3 * ONE) });
    const first = await order(c);
    expect(refusal((await quote(c, 2)).res)).toEqual(VALUE_REFUSED);
    // One completed order makes this customer established (threshold 1 above).
    await ready(first);
    await end(first, 'COMPLETED');
    await order(c, 2);
    await setValue({ newMaxPayable: yer(ONE) }); // no limit for established customers
    await order(c, 9);
  });

  it('frequency: below and at the limit pass, the next is refused until the window has passed', async () => {
    const c = await w.world.customer();
    await setFrequency({ maxOrders: 2, windowHours: 24 });
    const first = await order(c);
    await order(c);
    expect(refusal((await quote(c)).res)).toEqual(FREQUENCY_REFUSED);
    await prisma.order.update({
      where: { id: first },
      data: { placedAt: new Date(Date.now() - 25 * 3_600_000) },
    });
    await order(c);
  });

  it('frequency: orders the store or the platform ended never count; the customer’s own do', async () => {
    const c = await w.world.customer();
    await setFrequency({ maxOrders: 1, windowHours: 24 });

    await merchant(await order(c), 'reject', { reasonCode: 'OUT_OF_STOCK' });
    const staffCancelled = await order(c);
    await http()
      .post(`/api/v1/admin/orders/${staffCancelled}/cancel`)
      .set(ops)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ reasonCode: 'STORE_CANNOT_FULFIL', note: 'Store called', inventory: 'RELEASE' })
      .expect(200);
    const failed = await order(c);
    // A failure nobody confirmed as the customer's does not count.
    await ready(failed);
    await end(failed, 'FULFILLMENT_FAILED');
    const expired = await order(c);
    await prisma.order.update({
      where: { id: expired },
      data: { acceptanceDeadline: new Date(Date.now() - 1000) },
    });
    await prisma.order.update({
      where: { id: expired },
      data: {
        status: 'EXPIRED',
        version: { increment: 1 },
        closedAt: new Date(),
        closedReason: 'ACCEPTANCE_TIMEOUT',
      },
    });

    const own = await order(c);
    await http()
      .post(`/api/v1/orders/${own}/cancel`)
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);
    expect(refusal((await quote(c)).res)).toEqual(FREQUENCY_REFUSED);
  });

  it('frequency: parallel placements cannot pass it', async () => {
    const c = await w.world.customer();
    await setFrequency({ maxOrders: 1, windowHours: 24 });
    const q = await quote(c);
    const results = await Promise.all([place(c, q), place(c, q), place(c, q)]);
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(1);
  });

  it('frequency: the count is read after the customer lock is held', async () => {
    const c = await w.world.customer();
    await setFrequency({ maxOrders: 1, windowHours: 24 });
    const old = await order(c);
    await prisma.order.update({
      where: { id: old },
      data: { placedAt: new Date(Date.now() - 48 * 3_600_000) },
    });
    const q = await quote(c);
    let pending: Promise<{ status: number; body: { error?: { code: string } } }> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`cash-orders:${c.userId}`}))`;
        pending = place(c, q).then((r) => r);
        await new Promise((resolve) => setTimeout(resolve, 500));
        // Another placement's order becomes visible when the lock is released.
        await tx.order.update({ where: { id: old }, data: { placedAt: new Date() } });
      },
      { timeout: 10_000 },
    );
    expect(refusal(await pending!)).toEqual(FREQUENCY_REFUSED);
  });

  describe('what counts, through the real courier, store and support flows', () => {
    const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
    const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
        .set(auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body);
    const couriers = new Map<string, Auth>();
    let support: Auth;

    beforeAll(async () => {
      support = await w.world.staff('SUPPORT');
    });

    /** A new customer whose one allowed order in the window is the one under test. */
    const oneOrderCustomer = async () => {
      await setFrequency({ maxOrders: 1, windowHours: 24 });
      return w.world.customer();
    };
    const counted = async (c: Customer) => {
      const { res } = await quote(c);
      if (res.status === 201) return false;
      expect(refusal(res)).toEqual(FREQUENCY_REFUSED);
      return true;
    };

    /** An order picked up and on its way, then reported failed by its courier. */
    const failedDelivery = async (c: Customer, cause: string) => {
      const courier = await w.world.courier(ops, w.geo.cityId, { online: true, location: near });
      couriers.set(courier.userId, courier.auth);
      const orderId = await order(c);
      await merchant(orderId, 'accept');
      const d = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
      await app.get(DispatchService).startDue(d.id);
      const offer = await prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: d.id, status: 'PENDING' },
      });
      const auth = couriers.get(offer.courierId)!;
      await http()
        .post(`/api/v1/courier/offers/${offer.id}/accept`)
        .set(auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({})
        .expect(200);
      await merchant(orderId, 'start-preparing');
      await merchant(orderId, 'ready');
      for (const step of ['arrived', 'picked-up', 'departed']) {
        await act(auth, d.id, step).expect(200);
      }
      await act(auth, d.id, 'failed', { cause, note: 'Reported by the courier' }).expect(200);
      return { orderId, deliveryId: d.id };
    };

    const resolve = async (deliveryId: string, responsibleParty: string) => {
      const incident = await prisma.deliveryIncident.findUniqueOrThrow({ where: { deliveryId } });
      await http()
        .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
        .set(support)
        .send({ resolution: 'LOST', responsibleParty, note: 'Reviewed by support' })
        .expect(200);
    };

    it('a delivery failure counts only once confirmed as the customer’s', async () => {
      for (const [cause, party, counts] of [
        ['CUSTOMER_REFUSED', 'CUSTOMER', true],
        ['CUSTOMER_REFUSED', 'COURIER', false],
        ['CUSTOMER_REFUSED', 'MERCHANT', false],
        ['CUSTOMER_REFUSED', 'PLATFORM', false],
        ['CUSTOMER_REFUSED', 'UNDETERMINED', false],
        ['COURIER_PROBLEM', 'COURIER', false],
      ] as const) {
        const c = await oneOrderCustomer();
        const failed = await failedDelivery(c, cause);
        // Reported but not yet reviewed: nobody has said it was the customer.
        expect([cause, party, 'unresolved', await counted(c)]).toEqual([
          cause,
          party,
          'unresolved',
          false,
        ]);
        await resolve(failed.deliveryId, party);
        expect([cause, party, await counted(c)]).toEqual([cause, party, counts]);
      }
    });

    it('CUSTOMER_ASKED_SUPPORT counts unless another party is responsible', async () => {
      for (const [responsibleParty, counts] of [
        ['CUSTOMER', true],
        ['UNDETERMINED', true],
        ['MERCHANT', false],
        ['COURIER', false],
        ['PLATFORM', false],
      ] as const) {
        const c = await oneOrderCustomer();
        const orderId = await order(c);
        await http()
          .post(`/api/v1/admin/orders/${orderId}/cancel`)
          .set(ops)
          .set('Idempotency-Key', `k-${randomUUID()}`)
          .send({
            reasonCode: 'CUSTOMER_ASKED_SUPPORT',
            note: 'Asked on the phone',
            inventory: 'RELEASE',
            responsibleParty,
          })
          .expect(200);
        expect([responsibleParty, await counted(c)]).toEqual([responsibleParty, counts]);
      }
    });

    it('a customer’s cancellation after the store reported a missing item does not count', async () => {
      await w.order.setPolicy(ops, 'ordering.amendments', 'MARKET', w.geo.marketId, {
        responseSeconds: 600,
        onExpiry: 'CANCEL',
      });
      const grocery = await w.world.merchantWithStore(ops, w.geo, { kind: 'GROCERY' });
      const category = await http()
        .post(`/api/v1/merchant/stores/${grocery.storeId}/categories`)
        .set(grocery.owner)
        .send({ name: 'Grocery' })
        .expect(201);
      const milk = (
        await http()
          .post(`/api/v1/merchant/stores/${grocery.storeId}/products`)
          .set(grocery.owner)
          .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
          .expect(201)
      ).body.data.id as string;
      const stock = await http()
        .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
        .set(grocery.owner)
        .expect(200);
      const { itemId } = (stock.body.data as { productId: string; itemId: string }[]).find(
        (r) => r.productId === milk,
      )!;
      await http()
        .post(`/api/v1/merchant/stores/${grocery.storeId}/inventory/${itemId}/adjust`)
        .set(grocery.owner)
        .send({ onHand: 100, reason: 'Delivery received' })
        .expect(201);

      // null: the store reports nothing, so the same cancellation counts.
      for (const preference of [null, 'ASK_ME', 'REMOVE_AND_CONTINUE'] as const) {
        const c = await oneOrderCustomer();
        const { orderId } = await w.order.placeOrder(grocery, milk, {
          customer: c,
          quantity: 2,
          missingItemsPolicy: preference ?? 'ASK_ME',
        });
        if (preference) {
          const line = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
          await w.order
            .merchant(grocery.owner, orderId, 'unavailable-items', {
              expectedStatus: 'PLACED',
              items: [{ orderItemId: line.id, unavailableQuantity: 1 }],
            })
            .expect(200);
        }
        await http()
          .post(`/api/v1/orders/${orderId}/cancel`)
          .set(c.auth)
          .set('Idempotency-Key', `k-${randomUUID()}`)
          .send({})
          .expect(200);
        expect([preference, await counted(c)]).toEqual([preference, preference === null]);
      }
    });
  });

  it('an idempotent replay is the same order, not a second one', async () => {
    const c = await w.world.customer();
    await setFrequency({ maxOrders: 2, windowHours: 24 });
    const q = await quote(c);
    const key = `k-${randomUUID()}`;
    const first = await place(c, q, key).expect(201);
    const again = await place(c, q, key).expect(201);
    expect(again.body.data.id).toBe(first.body.data.id);
    await order(c);
    // At the limit now, and the replay still answers with its order.
    expect((await place(c, q, key).expect(201)).body.data.id).toBe(first.body.data.id);
  });

  it('online orders are neither limited nor counted; paying online is offered only when allowed', async () => {
    await w.enableOnline();
    try {
      await setValue({ newMaxPayable: yer(100) });
      const c = await w.world.customer();
      const online = await w.quoteOnline(c);
      expect([online.quote.status, online.quote.body.error]).toEqual([201, undefined]);
      await w.placeOnline(c);
      const q = await quote(c);
      expect(refusal(q.res)).toEqual(VALUE_REFUSED);
      expect(q.res.body.error.details).toEqual([{ field: 'alternative', issue: 'ONLINE' }]);

      await setValue(null);
      await setFrequency({ maxOrders: 1, windowHours: 24 });
      await order(c);
      await w.placeOnline(c);
      expect(refusal((await quote(c)).res)).toEqual(FREQUENCY_REFUSED);
    } finally {
      await w.order.setPolicy(
        await w.world.superAdmin(),
        'payment.methods',
        'MARKET',
        w.geo.marketId,
        null,
      );
    }
  });

  it('another market is unaffected: its limits and counts are its own', async () => {
    const other = await w.order.pricedShop(ops);
    await w.order.setPolicy(ops, 'customer.cash_orders', 'MARKET', other.geo.marketId, {
      newActiveOrders: 10,
      establishedActiveOrders: 10,
      establishedAfterCompletedOrders: 1,
      minAccountAgeDays: 0,
    });
    const c = await w.world.customer();
    await setValue({ newMaxPayable: yer(100) });
    await setFrequency({ maxOrders: 1, windowHours: 24 });
    for (let i = 0; i < 2; i++) {
      await w.order.placeOrder(other.shop, other.productId, {
        customer: c,
        location: CRATER,
        quantity: 2,
      });
    }
    expect(refusal((await quote(c)).res)).toEqual(VALUE_REFUSED);
    await setValue(null);
    await order(c); // the other market's two orders are not counted here
  });
});
