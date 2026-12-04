import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderDeadlineScheduler } from '../../src/modules/ordering/infrastructure/order-deadlines.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

/**
 * T-ORDER-005 (D-007), T-ORDER-006 (D-006), merchant accept/reject/progress, and the accept vs
 * expiry race (T-SEC-002) against real PostgreSQL.
 */
describe('Order lifecycle (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let grocery: { merchantId: string; storeId: string; owner: Auth };
  let ids: { kofta: string; rice: string; riceItem: string };
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  const product = async (owner: Auth, storeId: string, name: string, priceMinor: string) => {
    const cat = await http()
      .post(`/api/v1/merchant/stores/${storeId}/categories`)
      .set(owner)
      .send({ name: `C ${name} ${randomUUID().slice(0, 6)}` })
      .expect(201);
    return (
      await http()
        .post(`/api/v1/merchant/stores/${storeId}/products`)
        .set(owner)
        .send({ categoryId: cat.body.data.id, name, priceMinor })
        .expect(201)
    ).body.data.id as string;
  };

  /** A new customer places one cash order (D-021 allows one active order per new customer). */
  const order = async (storeId: string, productId: string, extra: Record<string, unknown> = {}) => {
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId, productId, quantity: 1 })
      .expect(201);
    const addressId = (
      await http()
        .post('/api/v1/me/addresses')
        .set(c.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location: CRATER,
          marketId: await world.storeMarket(storeId),
        })
        .expect(201)
    ).body.data.id as string;
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    const placed = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({ quoteId: quote.body.data.quoteId, addressId, paymentMethod: 'CASH', ...extra })
      .expect(201);
    return { customer: c, orderId: placed.body.data.id as string };
  };

  const act = (auth: Auth, path: string, body: Record<string, unknown> = {}, k = key()) =>
    http().post(path).set(auth).set('Idempotency-Key', k).send(body);

  const state = async (orderId: string) => {
    const o = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payments: true, history: true },
    });
    return {
      status: o.status,
      payment: o.payments[0]?.status,
      transitions: o.history.length,
      reason: o.closedReason,
    };
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    const finance = await world.staff('FINANCE');
    const geo = await world.geography(ops);
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope: 'MARKET', scopeId: geo.marketId, deliveryFeeMinor: '50000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: geo.marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1000,
        fixture: true,
      })
      .expect(201);
    await world.marketCashLimit(finance, geo.marketId);
    shop = await world.merchantWithStore(ops, geo);
    grocery = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    const rice = await product(grocery.owner, grocery.storeId, 'Rice 1 kg', '90000');
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    const riceItem = stock.body.data.find((r: { productId: string }) => r.productId === rice)
      .itemId as string;
    await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/inventory/${riceItem}/adjust`)
      .set(grocery.owner)
      .send({ onHand: 50, reason: 'Delivery received' })
      .expect(201);
    ids = { kofta: await product(shop.owner, shop.storeId, 'Kofta', '120000'), rice, riceItem };
  });

  afterAll(async () => {
    await app.close();
  });

  it('customers cancel before acceptance only: cash voided, stock released, replay-safe', async () => {
    const { customer, orderId } = await order(grocery.storeId, ids.rice, {
      missingItemsPolicy: 'ASK_ME',
    });
    expect(
      (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.riceItem } })).reserved,
    ).toBe(1);
    const k = key();
    const cancelled = await act(
      customer.auth,
      `/api/v1/orders/${orderId}/cancel`,
      { expectedStatus: 'PLACED' },
      k,
    ).expect(200);
    expect(cancelled.body.data).toMatchObject({ from: 'PLACED', to: 'CANCELLED' });
    await act(
      customer.auth,
      `/api/v1/orders/${orderId}/cancel`,
      { expectedStatus: 'PLACED' },
      k,
    ).expect(200); // replay
    const again = await act(customer.auth, `/api/v1/orders/${orderId}/cancel`);
    expect([again.status, again.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    expect(await state(orderId)).toEqual({
      status: 'CANCELLED',
      payment: 'VOIDED',
      transitions: 2,
      reason: 'CUSTOMER_REQUEST',
    });
    expect(
      (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.riceItem } })).reserved,
    ).toBe(0);
    const view = await http().get(`/api/v1/orders/${orderId}`).set(customer.auth).expect(200);
    expect(view.body.data.customerStatus).toBe('CANCELLED');
    expect(
      await prisma.outboxMessage.count({
        where: { aggregateId: orderId, eventType: 'order.cancelled' },
      }),
    ).toBe(1);

    const other = await order(shop.storeId, ids.kofta);
    await act(shop.owner, `/api/v1/merchant/orders/${other.orderId}/accept`).expect(200);
    const late = await act(other.customer.auth, `/api/v1/orders/${other.orderId}/cancel`);
    expect([late.status, late.body.error.code]).toEqual([403, 'ORDER_ACTION_NOT_ALLOWED']);
    const notMine = await act(
      (await world.customer()).auth,
      `/api/v1/orders/${other.orderId}/cancel`,
    );
    expect(notMine.status).toBe(404);
  });

  it('merchants accept, prepare and mark ready; stale screens get 409; other merchants 404', async () => {
    const { customer, orderId } = await order(shop.storeId, ids.kofta);
    const board = await http()
      .get(`/api/v1/merchant/orders?storeId=${shop.storeId}&status=PLACED`)
      .set(shop.owner)
      .expect(200);
    expect(board.body.data.some((o: { id: string }) => o.id === orderId)).toBe(true);

    const stranger = await world.merchantWithStore(ops, {
      marketId: (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).marketId,
      cityId: (await prisma.store.findUniqueOrThrow({ where: { id: shop.storeId } })).cityId,
    });
    expect((await act(stranger.owner, `/api/v1/merchant/orders/${orderId}/accept`)).status).toBe(
      404,
    );
    expect(
      (await http().get(`/api/v1/merchant/orders?storeId=${shop.storeId}`).set(stranger.owner))
        .status,
    ).toBe(404);

    await act(shop.owner, `/api/v1/merchant/orders/${orderId}/accept`, {
      expectedStatus: 'PLACED',
    }).expect(200);
    const stale = await act(shop.owner, `/api/v1/merchant/orders/${orderId}/accept`, {
      expectedStatus: 'PLACED',
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    const skip = await act(shop.owner, `/api/v1/merchant/orders/${orderId}/ready`);
    expect(skip.body.error.code).toBe('ORDER_STATE_CONFLICT'); // must prepare first
    await act(shop.owner, `/api/v1/merchant/orders/${orderId}/start-preparing`).expect(200);
    await act(shop.owner, `/api/v1/merchant/orders/${orderId}/ready`).expect(200);
    expect(await state(orderId)).toEqual({
      status: 'READY',
      payment: 'EXPECTED',
      transitions: 4,
      reason: null,
    });
    const view = await http().get(`/api/v1/orders/${orderId}`).set(customer.auth).expect(200);
    expect(view.body.data.customerStatus).toBe('READY_FINDING_COURIER');
    const history = await http()
      .get(`/api/v1/orders/${orderId}/status-history`)
      .set(customer.auth)
      .expect(200);
    expect(
      history.body.data.map(
        (h: { toStatus: string; actorType: string }) => `${h.toStatus}:${h.actorType}`,
      ),
    ).toEqual(['PLACED:CUSTOMER', 'ACCEPTED:MERCHANT', 'PREPARING:MERCHANT', 'READY:MERCHANT']);
  });

  it('a quote places at most one order, even after the first one was cancelled', async () => {
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.kofta, quantity: 1 })
      .expect(201);
    const addressId = (
      await http()
        .post('/api/v1/me/addresses')
        .set(c.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location: CRATER,
          marketId: await world.storeMarket(shop.storeId),
        })
        .expect(201)
    ).body.data.id as string;
    const quoteId = (
      await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId, paymentMethod: 'CASH' })
        .expect(201)
    ).body.data.quoteId as string;
    const body = { quoteId, addressId, paymentMethod: 'CASH' };
    const first = await act(c.auth, '/api/v1/orders', body).expect(201);
    await act(c.auth, `/api/v1/orders/${first.body.data.id}/cancel`).expect(200);
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.kofta, quantity: 1 })
      .expect(201);
    const reused = await act(c.auth, '/api/v1/orders', body);
    expect([reused.status, reused.body.error.code]).toEqual([409, 'QUOTE_ALREADY_USED']);
  });

  it('merchant order detail: own branch only, no customer contact, server countdown', async () => {
    const { orderId } = await order(shop.storeId, ids.kofta, { notes: 'Extra napkins' });
    const detail = await http()
      .get(`/api/v1/merchant/orders/${orderId}`)
      .set(shop.owner)
      .expect(200);
    const d = detail.body.data;
    expect(d).toMatchObject({
      id: orderId,
      status: 'PLACED',
      notes: 'Extra napkins',
      deliveryMode: 'PLATFORM_ONLY',
      payment: { method: 'CASH', status: 'EXPECTED' },
      items: [expect.objectContaining({ productName: 'Kofta', quantity: 1 })],
      history: [expect.objectContaining({ toStatus: 'PLACED', actorType: 'CUSTOMER' })],
    });
    expect(d.secondsToAccept).toBeGreaterThan(7 * 60);
    expect(d.secondsToAccept).toBeLessThanOrEqual(8 * 60);
    const text = JSON.stringify(d);
    expect(text).not.toMatch(/contactPhone|addressDetails|deliveryLat|courierNotes|\+967/);

    const list = await http()
      .get(`/api/v1/merchant/orders?storeId=${shop.storeId}`)
      .set(shop.owner)
      .expect(200);
    expect(
      list.body.data.find((o: { id: string }) => o.id === orderId).secondsToAccept,
    ).toBeGreaterThan(0);

    const cityId = (await prisma.store.findUniqueOrThrow({ where: { id: shop.storeId } })).cityId;
    const marketId = (await prisma.order.findUniqueOrThrow({ where: { id: orderId } })).marketId;
    const stranger = await world.merchantWithStore(ops, { marketId, cityId });
    await http().get(`/api/v1/merchant/orders/${orderId}`).set(stranger.owner).expect(404);
    await http().get(`/api/v1/merchant/orders/${randomUUID()}`).set(shop.owner).expect(404);

    await act(shop.owner, `/api/v1/merchant/orders/${orderId}/accept`).expect(200);
    const accepted = await http()
      .get(`/api/v1/merchant/orders/${orderId}`)
      .set(shop.owner)
      .expect(200);
    expect(accepted.body.data.secondsToAccept).toBeNull();
  });

  it('merchants reject with a reason: stock released, cash voided', async () => {
    const { orderId } = await order(grocery.storeId, ids.rice, {
      missingItemsPolicy: 'REMOVE_AND_CONTINUE',
    });
    expect((await act(grocery.owner, `/api/v1/merchant/orders/${orderId}/reject`)).status).toBe(
      400,
    );
    await act(grocery.owner, `/api/v1/merchant/orders/${orderId}/reject`, {
      reasonCode: 'OUT_OF_STOCK',
      note: 'Truck late',
    }).expect(200);
    expect(await state(orderId)).toEqual({
      status: 'REJECTED',
      payment: 'VOIDED',
      transitions: 2,
      reason: 'OUT_OF_STOCK',
    });
    const reservation = await prisma.inventoryReservation.findFirstOrThrow({ where: { orderId } });
    expect(reservation.status).toBe('RELEASED');
  });

  it('D-006: expiry after the deadline; a late accept is refused even before the sweep', async () => {
    const lifecycle = app.get(OrderLifecycle);
    const a = await order(shop.storeId, ids.kofta);
    const b = await order(shop.storeId, ids.kofta);
    for (const id of [a.orderId, b.orderId]) {
      await prisma.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${id}::uuid`;
    }
    const late = await act(shop.owner, `/api/v1/merchant/orders/${a.orderId}/accept`);
    expect([late.status, late.body.error.code]).toEqual([409, 'ACCEPTANCE_DEADLINE_PASSED']);
    await expect(
      prisma.$executeRaw`UPDATE orders SET status = 'ACCEPTED', version = version + 1 WHERE id = ${a.orderId}::uuid`,
    ).rejects.toThrow(/deadline passed/); // the database refuses it too

    expect(await lifecycle.expireDue()).toBeGreaterThanOrEqual(2);
    for (const id of [a.orderId, b.orderId]) {
      expect(await state(id)).toEqual({
        status: 'EXPIRED',
        payment: 'VOIDED',
        transitions: 2,
        reason: 'ACCEPTANCE_TIMEOUT',
      });
    }
    expect(await lifecycle.expireOne(a.orderId)).toBe(false); // idempotent
    const view = await http().get(`/api/v1/orders/${a.orderId}`).set(a.customer.auth).expect(200);
    expect(view.body.data.customerStatus).toBe('STORE_DID_NOT_RESPOND');

    const fresh = await order(shop.storeId, ids.kofta);
    expect(await lifecycle.expireOne(fresh.orderId)).toBe(false); // deadline not reached
    expect((await state(fresh.orderId)).status).toBe('PLACED');
  });

  it('accept and expiry racing at the deadline: exactly one wins, effects match (T-SEC-002)', async () => {
    const lifecycle = app.get(OrderLifecycle);
    const sleepUntil = (t: number) =>
      new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())));
    const outcomes = new Set<string>();
    // The merchant's accept lands from 400 ms before to 250 ms after the deadline; the expiry job
    // fires just after it (as the delayed job does). Whatever the interleaving, exactly one
    // transition leaves PLACED and its effects match the winner.
    for (const offsetMs of [-400, -250, -40, -5, 0, 5, 40, 250]) {
      const { orderId } = await order(shop.storeId, ids.kofta);
      const rows = await prisma.$queryRaw<{ deadline: Date }[]>`
        UPDATE orders SET acceptance_deadline = now() + interval '800 milliseconds'
         WHERE id = ${orderId}::uuid RETURNING acceptance_deadline AS deadline`;
      const deadline = rows[0]!.deadline.getTime();
      const [accept, expired] = await Promise.all([
        sleepUntil(deadline + offsetMs).then(() =>
          act(shop.owner, `/api/v1/merchant/orders/${orderId}/accept`),
        ),
        sleepUntil(deadline + 2).then(() => lifecycle.expireOne(orderId)),
      ]);
      // The sweeper is the safety net if the job ran a hair early on the database clock.
      if (!expired && accept.status !== 200) await lifecycle.expireDue();
      const s = await state(orderId);
      expect(s.transitions).toBe(2); // exactly one transition out of PLACED
      outcomes.add(s.status);
      if (s.status === 'ACCEPTED') {
        expect([accept.status, expired, s.payment]).toEqual([200, false, 'EXPECTED']);
      } else {
        expect(s.status).toBe('EXPIRED');
        expect(accept.status).toBe(409);
        expect(['ACCEPTANCE_DEADLINE_PASSED', 'ORDER_STATE_CONFLICT']).toContain(
          accept.body.error.code,
        );
        expect(s.payment).toBe('VOIDED');
      }
    }
    expect(outcomes.has('ACCEPTED')).toBe(true); // early accepts won
    expect(outcomes.has('EXPIRED')).toBe(true); // late accepts lost
  });

  it('order.placed schedules one delayed expiry job per order (jobId de-duplicates)', async () => {
    const scheduler = new OrderDeadlineScheduler(
      new EventHandlerRegistry(),
      app.get<AppEnv>(APP_ENV),
    );
    try {
      const orderId = randomUUID();
      const event = {
        messageId: randomUUID(),
        eventType: 'order.placed',
        aggregateType: 'order',
        aggregateId: orderId,
        aggregateVersion: '0',
        payload: { orderId, acceptanceDeadline: new Date(Date.now() + 8 * 60_000).toISOString() },
        headers: {},
        occurredAt: new Date().toISOString(),
      };
      await scheduler.handle(event);
      await scheduler.handle({ ...event, messageId: randomUUID() }); // redelivery
      const job = await scheduler.queue.getJob(`expire-${orderId}`);
      expect(job?.data).toEqual({ orderId });
      expect(job?.opts.delay).toBeGreaterThan(7 * 60_000);
      expect(await scheduler.queue.getDelayedCount()).toBeGreaterThanOrEqual(1);
      await job?.remove();
    } finally {
      await scheduler.beforeApplicationShutdown();
    }
  });
});
