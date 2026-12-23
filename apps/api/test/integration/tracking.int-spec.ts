import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { REALTIME_PATH } from '../../src/platform/realtime/redis-io.adapter.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, rand } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const EVENT = 'delivery.location_updated';
/** Where the courier starts (before pickup) and where they are on the way. */
const AT_DISPATCH = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
const EN_ROUTE_AT = { lat: CRATER.lat + 0.001234567, lng: CRATER.lng + 0.000765432 };
const ROUNDED = { lat: 12.7809, lng: 45.0375 };
const roundTo4 = (value: number) => Math.round(value * 10_000) / 10_000;

/**
 * T-MOBILE-004 (plan §16.3): when a customer may see the courier's position, against the real API,
 * PostgreSQL and Redis, including the live event through the gateway.
 */
describe('Order tracking (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let redis: RedisService;
  let dispatch: DispatchService;
  let url: string;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const sockets: Socket[] = [];
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  type Courier = Awaited<ReturnType<ReturnType<typeof marketplace>['courier']>>;

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  async function clearKeys(pattern: string) {
    const keys = await redis.client.keys(pattern);
    if (keys.length) await redis.client.del(...keys);
  }

  /** A fix taken now. The stored one is aged first, so the jump between test points is plausible. */
  async function report(courier: Courier, point = EN_ROUTE_AT, recordedAt = new Date()) {
    await clearKeys('rl:courier-location*');
    await prisma.$executeRaw`UPDATE courier_locations SET recorded_at = recorded_at - interval '10 minutes'
      WHERE courier_id = ${courier.userId}::uuid`;
    const res = await http()
      .post('/api/v1/courier/me/location')
      .set(courier.auth)
      .send({ ...point, recordedAt: recordedAt.toISOString() })
      .expect(200);
    return res.body.data as { accepted: boolean; flag: string | null };
  }

  const tracking = async (auth: Auth, orderId: string) =>
    (await http().get(`/api/v1/orders/${orderId}/tracking`).set(auth).expect(200)).body.data;

  const settle = (ms = 400) => new Promise((r) => setTimeout(r, ms));

  /** A socket of the account, collecting every position it is sent. */
  async function listen(auth: Auth): Promise<unknown[]> {
    const socket = io(url, {
      path: REALTIME_PATH,
      auth: { token: auth.Authorization.slice('Bearer '.length) },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    const got: unknown[] = [];
    socket.on(EVENT, (p: unknown) => got.push(p));
    await new Promise<void>((resolve, reject) => {
      socket.once('ready', () => resolve());
      socket.once('connect_error', reject);
    });
    return got;
  }

  type Shop = Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;

  async function order(shop: Shop) {
    const placed = await orders.placeOrder(shop.shop, shop.productId);
    await orders.merchant(shop.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    return { ...placed, deliveryId: d.id, expected: d.expectedCashMinor.toString() };
  }

  async function assign(deliveryId: string, courier: Courier) {
    await dispatch.startDue(deliveryId);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId, courierId: courier.userId, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
  }

  async function ready(shop: Shop, orderId: string) {
    await orders.merchant(shop.shop.owner, orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, orderId, 'ready').expect(200);
  }

  /** Own market and courier; the delivery walked to `to`. */
  async function scene(to: 'assigned' | 'picked-up' | 'departed' = 'departed') {
    const shop = await orders.pricedShop(ops);
    const courier = await world.courier(ops, shop.geo.cityId, {
      online: true,
      location: AT_DISPATCH,
    });
    const t = await order(shop);
    await assign(t.deliveryId, courier);
    if (to !== 'assigned') {
      await ready(shop, t.orderId);
      const steps =
        to === 'departed' ? ['arrived', 'picked-up', 'departed'] : ['arrived', 'picked-up'];
      for (const step of steps) await act(courier.auth, t.deliveryId, step).expect(200);
    }
    return { shop, courier, ...t };
  }

  async function setTracking(marketId: string, change: object) {
    await orders.setPolicy(ops, 'delivery.tracking', 'MARKET', marketId, {
      enabled: true,
      visibleFrom: 'EN_ROUTE',
      maxAgeSeconds: 60,
      minIntervalSeconds: 10,
      decimals: 4,
      ...change,
    });
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    redis = app.get(RedisService);
    await redis.ping();
    await clearKeys('rl:*');
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterEach(() => {
    for (const s of sockets.splice(0)) s.disconnect();
  });

  afterAll(async () => {
    await app.close();
  });

  it('shows a position only while on the way, through every status of a delivery', async () => {
    const shop = await orders.pricedShop(ops);
    const courier = await world.courier(ops, shop.geo.cityId, {
      online: true,
      location: AT_DISPATCH,
    });
    const t = await order(shop);
    const events = await listen(t.customer.auth);
    const hidden = async (state: string) => {
      const view = await tracking(t.customer.auth, t.orderId);
      expect([view.state, view.position, view.straightLineMeters]).toEqual([state, null, null]);
    };

    await hidden('NOT_STARTED'); // PENDING
    await dispatch.startDue(t.deliveryId);
    await hidden('NOT_STARTED'); // SEARCHING
    await assign(t.deliveryId, courier);
    await report(courier);
    await hidden('NOT_STARTED'); // ASSIGNED
    await ready(shop, t.orderId);
    await act(courier.auth, t.deliveryId, 'arrived').expect(200);
    await report(courier);
    await hidden('NOT_STARTED'); // AT_STORE
    await act(courier.auth, t.deliveryId, 'picked-up').expect(200);
    await report(courier);
    await hidden('NOT_STARTED'); // PICKED_UP, visible from EN_ROUTE by default
    await settle();
    expect(events).toEqual([]);

    await act(courier.auth, t.deliveryId, 'departed').expect(200);
    const outbox = await prisma.outboxMessage.count();
    const audits = await prisma.auditLog.count();
    await report(courier);
    const view = await tracking(t.customer.auth, t.orderId);
    expect(view).toMatchObject({
      state: 'ON_THE_WAY',
      position: ROUNDED,
      destination: CRATER,
      store: CRATER,
      staleAfterSeconds: 60,
      minIntervalSeconds: 10,
    });
    expect(view.straightLineMeters).toBeGreaterThan(130);
    expect(view.straightLineMeters).toBeLessThan(170);
    expect(Object.keys(view.position).sort()).toEqual(['lat', 'lng', 'recordedAt']);
    expect(JSON.stringify(view)).not.toContain(courier.phone);
    await settle();
    expect(events).toEqual([
      { orderId: t.orderId, ...ROUNDED, recordedAt: view.position.recordedAt },
    ]);
    // A report stores nothing new beyond the courier's own location rows.
    expect([await prisma.outboxMessage.count(), await prisma.auditLog.count()]).toEqual([
      outbox,
      audits,
    ]);

    await act(courier.auth, t.deliveryId, 'delivered', { collectedMinor: t.expected }).expect(200);
    await hidden('ENDED');
    await clearKeys('tracking:sent:*');
    await http()
      .put('/api/v1/courier/me/availability')
      .set(courier.auth)
      .send({ available: true })
      .expect(200);
    await report(courier);
    await hidden('ENDED');
    await settle();
    expect(events).toHaveLength(1);
  });

  it('can start at pickup when the policy says so, never with a fix taken before it', async () => {
    const t = await scene('assigned');
    await setTracking(t.shop.geo.marketId, { visibleFrom: 'PICKED_UP' });
    await ready(t.shop, t.orderId);
    await act(t.courier.auth, t.deliveryId, 'arrived').expect(200);
    await report(t.courier);
    await act(t.courier.auth, t.deliveryId, 'picked-up').expect(200);
    // Fresh, but taken before the goods were theirs: it could be another customer's door.
    expect((await tracking(t.customer.auth, t.orderId)).state).toBe('UNAVAILABLE');
    // Sent now, taken before pickup (a queued report): still not shown.
    await report(t.courier, EN_ROUTE_AT, new Date(Date.now() - 20_000));
    expect((await tracking(t.customer.auth, t.orderId)).position).toBeNull();
    await report(t.courier);
    expect((await tracking(t.customer.auth, t.orderId)).position).toMatchObject(ROUNDED);
  });

  it('shows nothing of a failed, returned or cancelled delivery', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    await act(t.courier.auth, t.deliveryId, 'failed', {
      cause: 'SAFETY_INCIDENT',
      note: 'Road closed',
    }).expect(200);
    await report(t.courier);
    expect(await tracking(t.customer.auth, t.orderId)).toMatchObject({
      state: 'ENDED',
      position: null,
    });
    await prisma.delivery.update({
      where: { id: t.deliveryId },
      data: { status: 'RETURNED', closedReason: 'RETURNED_TO_STORE', version: { increment: 1 } },
    });
    await report(t.courier);
    expect((await tracking(t.customer.auth, t.orderId)).state).toBe('ENDED');

    const c = await scene('assigned');
    const cancelledEvents = await listen(c.customer.auth);
    const support = await world.staff('SUPPORT');
    await http()
      .post(`/api/v1/admin/orders/${c.orderId}/cancel`)
      .set(support)
      .set('Idempotency-Key', key())
      .send({ reasonCode: 'CUSTOMER_ASKED_SUPPORT', note: 'Asked by phone', inventory: 'RELEASE' })
      .expect(200);
    await report(c.courier);
    expect(await tracking(c.customer.auth, c.orderId)).toMatchObject({
      state: 'ENDED',
      position: null,
    });
    await settle();
    expect([events, cancelledEvents]).toEqual([[], []]);
  });

  it('is the own customer’s only: others get 404, merchant and courier sessions 403', async () => {
    const t = await scene();
    const other = await world.customer();
    const theirs = await listen(other.auth);
    const couriers = await listen(t.courier.auth);
    const merchants = await listen(t.shop.shop.owner);
    const mine = await listen(t.customer.auth);
    await report(t.courier);
    await settle();
    expect(mine).toHaveLength(1);
    expect([theirs, couriers, merchants]).toEqual([[], [], []]);

    const path = `/api/v1/orders/${t.orderId}/tracking`;
    const res = await http().get(path).set(other.auth).expect(404);
    expect(res.body.error.code).toBe('ORDER_NOT_FOUND');
    await http().get(path).set(t.courier.auth).expect(403);
    await http().get(path).set(t.shop.shop.owner).expect(403);
    await http().get(path).expect(401);
    const own = await http().get(path).set(t.customer.auth).expect(200);
    expect(own.headers['cache-control']).toBe('no-store');
  });

  it('hides flagged and old fixes, and everything when the policy is off', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    await report(t.courier);
    await settle();
    await clearKeys('tracking:sent:*');

    // A jump of kilometres in an instant is flagged: the position does not move, nothing is sent.
    await clearKeys('rl:courier-location*');
    const jump = await http()
      .post('/api/v1/courier/me/location')
      .set(t.courier.auth)
      .send({ lat: CRATER.lat + 0.2, lng: CRATER.lng, recordedAt: new Date().toISOString() })
      .expect(200);
    expect(jump.body.data).toEqual({ accepted: false, flag: 'IMPLAUSIBLE_SPEED' });
    expect((await tracking(t.customer.auth, t.orderId)).position).toMatchObject(ROUNDED);
    await settle();
    expect(events).toHaveLength(1);

    await prisma.$executeRaw`UPDATE courier_locations SET recorded_at = now() - interval '61 seconds'
      WHERE courier_id = ${t.courier.userId}::uuid`;
    expect(await tracking(t.customer.auth, t.orderId)).toMatchObject({
      state: 'UNAVAILABLE',
      position: null,
      straightLineMeters: null,
    });

    await setTracking(t.shop.geo.marketId, { enabled: false });
    await report(t.courier);
    expect(await tracking(t.customer.auth, t.orderId)).toMatchObject({
      state: 'UNAVAILABLE',
      position: null,
    });
    await settle();
    expect(events).toHaveLength(1);

    await setTracking(t.shop.geo.marketId, { decimals: 3 });
    expect((await tracking(t.customer.auth, t.orderId)).position).toMatchObject({
      lat: 12.781,
      lng: 45.037,
    });
  });

  it('sends at most one event per interval and delivery', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    await report(t.courier);
    await settle();
    await report(t.courier);
    await report(t.courier);
    await settle();
    expect(events).toHaveLength(1);
    const stored = `tracking:sent:${t.deliveryId}`;
    expect(await redis.client.get(stored)).toBe('1'); // no position in Redis
    const ttl = await redis.client.pttl(stored);
    expect(ttl).toBeGreaterThan(5000);
    expect(ttl).toBeLessThanOrEqual(10_000);
    await redis.client.del(stored);
    await report(t.courier);
    await settle();
    expect(events).toHaveLength(2);
  });

  it('a Redis failure never fails the courier’s report', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    /** Makes one Redis command fail for one report; returns how often it was tried. */
    async function reportWithout(command: 'set' | 'publish') {
      const client = redis.client as unknown as Record<string, unknown>;
      let tried = 0;
      client[command] = () => {
        tried++;
        return Promise.reject(new Error('redis down'));
      };
      try {
        expect(await report(t.courier)).toEqual({ accepted: true, flag: null });
        await settle();
      } finally {
        delete client[command]; // back to the prototype's command
      }
      return tried;
    }
    expect(await reportWithout('set')).toBe(1);
    expect(await reportWithout('publish')).toBeGreaterThanOrEqual(1);
    expect(events).toEqual([]);
    expect((await tracking(t.customer.auth, t.orderId)).position).toMatchObject(ROUNDED);
  });

  it('follows a reassignment: the old courier disappears, the new one only from then on', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    await report(t.courier);
    await settle();
    await clearKeys('tracking:sent:*');
    // The second courier's last fix is elsewhere (their own last stop).
    const next = await world.courier(ops, t.shop.geo.cityId, {
      online: true,
      location: AT_DISPATCH,
    });
    const held = (await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } }))
      .assignmentId!;
    await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/reassign`)
      .set(ops)
      .send({
        courierId: next.userId,
        expectedAssignmentId: held,
        reason: 'Motorbike broke down',
        evidence: 'Both couriers confirmed the handover by phone',
      })
      .expect(200);
    expect(await tracking(t.customer.auth, t.orderId)).toMatchObject({
      state: 'UNAVAILABLE',
      position: null,
    });
    // The first courier is still online and reporting: nobody is told.
    await report(t.courier);
    await settle();
    expect(events).toHaveLength(1);
    expect((await tracking(t.customer.auth, t.orderId)).position).toBeNull();

    await report(next);
    await settle();
    expect(events).toHaveLength(2);
    expect((await tracking(t.customer.auth, t.orderId)).position).toMatchObject(ROUNDED);
  });

  it('shows nothing when the courier holds two deliveries', async () => {
    const t = await scene();
    const events = await listen(t.customer.auth);
    const other = await order(t.shop);
    // Nothing in the application does this; the rule must hold if it ever happens.
    await prisma.deliveryAssignment.create({
      data: { deliveryId: other.deliveryId, courierId: t.courier.userId, leg: 'PLATFORM' },
    });
    await report(t.courier);
    await settle();
    expect(await tracking(t.customer.auth, t.orderId)).toMatchObject({
      state: 'UNAVAILABLE',
      position: null,
    });
    expect((await tracking(other.customer.auth, other.orderId)).position).toBeNull();
    expect(events).toEqual([]);
  });

  it('shows no courier near the pickup of a branch that hides its address', async () => {
    const t = await scene();
    const kind = `T_${rand()}`;
    await prisma.storeType.create({
      data: {
        code: kind,
        name: 'Home cook',
        nameAr: 'طبخ منزلي',
        icon: 'home_kitchen',
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        hidesAddress: true,
      },
    });
    await prisma.store.update({ where: { id: t.shop.shop.storeId }, data: { kind } });
    const events = await listen(t.customer.auth);
    const at = (north: number) => ({ lat: CRATER.lat + north, lng: CRATER.lng });
    const send = async (north: number) => {
      await clearKeys('tracking:sent:*');
      expect((await report(t.courier, at(north))).accepted).toBe(true);
      await settle();
      return tracking(t.customer.auth, t.orderId);
    };

    // The door itself, then about 890 m away.
    for (const north of [0, 0.008]) {
      const near = await send(north);
      expect([near.state, near.position, near.straightLineMeters]).toEqual([
        'NOT_STARTED',
        null,
        null,
      ]);
      expect(near.store).toEqual({ lat: 12.78, lng: 45.04 });
    }
    expect(events).toEqual([]);

    const far = await send(0.01); // about 1.1 km
    expect([far.state, far.position.lat]).toEqual(['ON_THE_WAY', roundTo4(at(0.01).lat)]);
    expect(events).toHaveLength(1);

    // A failed type lookup hides the courier and keeps the store point rounded.
    const merchants = app.get(MerchantQueries);
    merchants.hidesAddress = () => Promise.reject(new Error('unavailable'));
    try {
      const doubtful = await send(0.004);
      expect(doubtful.position).toBeNull();
      expect(doubtful.store).toEqual({ lat: 12.78, lng: 45.04 });
      expect(events).toHaveLength(1);
    } finally {
      // Back to the class's own method.
      delete (merchants as Partial<MerchantQueries>).hidesAddress;
    }
  });
});
