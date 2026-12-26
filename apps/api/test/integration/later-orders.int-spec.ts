import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderParties } from '../../src/modules/ordering/application/order-parties.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { emptyEventBacklog } from '../helpers/integration-module.js';
import { WorkerModule } from '../../src/worker.module.js';
import { type Auth, CRATER, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-ORDER-011 step 2 (D-100 to D-116): orders for a later time, through the real API against
 * real PostgreSQL and Redis. Clock shifts use the database owner: an order's window is
 * immutable for the application.
 */

const HOUR = 3_600_000;
const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

interface Window {
  startsAt: string;
  endsAt: string;
  localStart: string;
  localDate: string;
  timeZone: string;
  cancellationDeadline: string;
}

describe('Orders for a later time (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let lifecycle: OrderLifecycle;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let superAdmin: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    lifecycle = app.get(OrderLifecycle);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    superAdmin = await world.superAdmin();
  });

  afterAll(async () => {
    await app.close();
  });

  // ── fixtures ────────────────────────────────────────────────────────────────

  const POLICY = {
    enabled: true,
    daysAhead: 3,
    windowMinutes: 60,
    minNoticeMinutes: 120,
    answerMinutes: 30,
    minAnswerMinutes: 10,
    travelAllowanceMinutes: 30,
    cancelDeadlineMinutes: 120,
    completedOrdersForCash: 1,
    newOpenOrders: 1,
    establishedOpenOrders: 2,
    defaultOrdersPerWindow: 5,
  };

  async function restaurantType(): Promise<string> {
    const list = await http().get('/api/v1/admin/store-types').set(ops).expect(200);
    return (list.body.data as { id: string; code: string }[]).find((t) => t.code === 'RESTAURANT')!
      .id;
  }

  const allowType = async (marketId: string, allowed = true) =>
    http()
      .put(`/api/v1/admin/store-types/${await restaurantType()}/markets/${marketId}/later-orders`)
      .set(ops)
      .send({ allowed });

  const setStore = (owner: Auth, storeId: string, body: object) =>
    http().put(`/api/v1/merchant/stores/${storeId}/later-orders`).set(owner).send(body);

  /** A market and restaurant; by default the market, the kind and the store all offer later. */
  async function shop(options: { on?: boolean; policy?: object } = {}) {
    const priced = await orders.pricedShop(ops);
    if (options.on !== false) {
      await orders.setPolicy(ops, 'order.scheduled', 'MARKET', priced.geo.marketId, {
        ...POLICY,
        ...options.policy,
      });
      expect((await allowType(priced.geo.marketId)).status).toBe(200);
      await setStore(priced.shop.owner, priced.shop.storeId, { enabled: true }).expect(200);
    }
    return priced;
  }
  type Shop = Awaited<ReturnType<typeof shop>>;

  /** Database-owner work a test needs and the application may never do. */
  async function asOwner(sql: string, values: unknown[] = []): Promise<void> {
    const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(sql, values);
      await client.query('COMMIT');
    } finally {
      await client.end();
    }
  }

  /** The clock moves on an order: its window and cancellation deadline, minutes from now. */
  const moveWindow = (orderId: string, startsIn: number, cancelIn: number) =>
    asOwner(
      `UPDATE orders SET window_start = now() + make_interval(mins => $2),
              window_end = now() + make_interval(mins => $2 + 60),
              cancellation_deadline = now() + make_interval(mins => $3)
        WHERE id = $1`,
      [orderId, startsIn, cancelIn],
    );

  async function windows(storeId: string, auth?: Auth): Promise<Window[]> {
    const c = auth ?? (await world.customer()).auth;
    const res = await http().get(`/api/v1/checkout/windows?storeId=${storeId}`).set(c).expect(200);
    return res.body.data.windows as Window[];
  }

  type Customer = Awaited<ReturnType<typeof world.customer>>;

  /** A customer with a completed order behind them (D-111). */
  async function eligible(s: Shop, completed = 1): Promise<Customer> {
    const c = await world.customer();
    for (let i = 0; i < completed; i += 1) {
      const { orderId } = await orders.placeOrder(s.shop, s.productId, { customer: c });
      await asOwner(`UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1`, [
        orderId,
      ]);
    }
    return c;
  }

  async function address(s: Shop, c: Customer): Promise<string> {
    return (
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
          marketId: s.geo.marketId,
        })
        .expect(201)
    ).body.data.id as string;
  }

  /** Cart and quote for a window; the raw response of the quote. */
  async function quote(s: Shop, c: Customer, startsAt: string | null, extra: object = {}) {
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: s.shop.storeId, productId: s.productId, quantity: 1, replaceCart: true })
      .expect(201);
    const addressId = await address(s, c);
    const res = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({
        addressId,
        paymentMethod: 'CASH',
        ...(startsAt ? { windowStartsAt: startsAt } : {}),
        ...extra,
      });
    return { res, addressId };
  }

  const place = (c: Customer, quoteId: string, addressId: string) =>
    http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({ quoteId, addressId, paymentMethod: 'CASH' });

  /** A later order, placed. */
  async function later(
    s: Shop,
    options: { customer?: Customer; startsAt?: string; promoCode?: string } = {},
  ) {
    const c = options.customer ?? (await eligible(s));
    const startsAt = options.startsAt ?? (await windows(s.shop.storeId, c.auth))[2]!.startsAt;
    const q = await quote(
      s,
      c,
      startsAt,
      options.promoCode ? { promoCode: options.promoCode } : {},
    );
    expect(q.res.status).toBe(201);
    const res = await place(c, q.res.body.data.quoteId, q.addressId).expect(201);
    return { c, orderId: res.body.data.id as string, order: res.body.data, startsAt };
  }

  const cancel = (c: Customer, orderId: string) =>
    http()
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({});

  const merchant = (s: Shop, orderId: string, action: string, body: object = {}) =>
    orders.merchant(s.shop.owner, orderId, action, body);

  const view = async (c: Customer, orderId: string) =>
    (await http().get(`/api/v1/orders/${orderId}`).set(c.auth).expect(200)).body.data;

  const stored = (orderId: string) =>
    prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payments: true, deliveries: { include: { history: true } } },
    });

  async function member(s: Shop, role: 'MANAGER' | 'STAFF'): Promise<Auth> {
    const email = `${role.toLowerCase()}-${rand()}@example.test`;
    const inv = await http()
      .post(`/api/v1/admin/merchants/${s.shop.merchantId}/invitations`)
      .set(ops)
      .send({ email, role, allBranches: true })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: inv.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return login.body.data.accessToken
      ? { Authorization: `Bearer ${login.body.data.accessToken as string}` }
      : secondFactor(app, email, login.body.data);
  }

  /** Every day, the same hours. */
  const setHours = (s: Shop, opens: string, closes: string) =>
    http()
      .put(`/api/v1/merchant/stores/${s.shop.storeId}/hours`)
      .set(s.shop.owner)
      .send({
        intervals: Array.from({ length: 7 }, (_, dayOfWeek) => ({ dayOfWeek, opens, closes })),
      })
      .expect(200);

  const addClosure = (s: Shop, startsAt: Date | string, endsAt: Date | string) =>
    http()
      .post(`/api/v1/merchant/stores/${s.shop.storeId}/closures`)
      .set(s.shop.owner)
      .send({
        startsAt: new Date(startsAt).toISOString(),
        endsAt: new Date(endsAt).toISOString(),
        reason: 'Holiday',
      })
      .expect(201);

  // ── switched off, permission and settings ───────────────────────────────────

  describe('switched off and permission (D-102)', () => {
    it('offers nothing until the market, the kind of store and the store all allow it', async () => {
      const s = await shop({ on: false });
      const c = await eligible(s);
      const nothing = async () => {
        const res = await http()
          .get(`/api/v1/checkout/windows?storeId=${s.shop.storeId}`)
          .set(c.auth)
          .expect(200);
        expect(res.body.data).toEqual({ offered: false, windows: [] });
      };
      const tomorrow = new Date(Math.ceil(Date.now() / HOUR) * HOUR + 24 * HOUR).toISOString();
      const refused = async () => {
        const q = await quote(s, c, tomorrow);
        expect(q.res.status).toBe(422);
        expect(q.res.body.error.code).toBe('LATER_ORDERS_UNAVAILABLE');
      };
      await nothing();
      await refused();
      const early = await setStore(s.shop.owner, s.shop.storeId, { enabled: true }).expect(422);
      expect(early.body.error.code).toBe('LATER_ORDERS_NOT_ALLOWED');

      // The market alone is not enough, nor the kind of store alone.
      await orders.setPolicy(ops, 'order.scheduled', 'MARKET', s.geo.marketId, POLICY);
      await nothing();
      await setStore(s.shop.owner, s.shop.storeId, { enabled: true }).expect(422);
      expect((await allowType(s.geo.marketId)).status).toBe(200);
      await nothing();
      await setStore(s.shop.owner, s.shop.storeId, { enabled: true }).expect(200);
      expect((await windows(s.shop.storeId, c.auth)).length).toBeGreaterThan(20);

      // Withdrawing the permission stops new ones; the store can still switch itself off.
      expect((await allowType(s.geo.marketId, false)).status).toBe(200);
      await nothing();
      await refused();
      await setStore(s.shop.owner, s.shop.storeId, { ordersPerWindow: 9 }).expect(422);
      await setStore(s.shop.owner, s.shop.storeId, { enabled: false }).expect(200);
    });

    it('a store that counts stock offers none (D-106), nor does a paused one', async () => {
      const s = await shop();
      await prisma.store.update({
        where: { id: s.shop.storeId },
        data: { inventoryMode: 'TRACKED' },
      });
      expect(await windows(s.shop.storeId)).toEqual([]);
      const settings = await http()
        .get(`/api/v1/admin/stores/${s.shop.storeId}/later-orders`)
        .set(ops)
        .expect(200);
      expect(settings.body.data.unavailableReason).toBe('STOCK_COUNTED');
      await prisma.store.update({
        where: { id: s.shop.storeId },
        data: { inventoryMode: 'AVAILABILITY_ONLY' },
      });
      await http()
        .post(`/api/v1/merchant/stores/${s.shop.storeId}/status`)
        .set(s.shop.owner)
        .send({ status: 'PAUSED' })
        .expect(200);
      expect(await windows(s.shop.storeId)).toEqual([]);
    });

    it('only the owner or a manager of that store changes its settings; the changes are audited', async () => {
      const s = await shop();
      const other = await shop({ on: false });
      const staffMember = await member(s, 'STAFF');
      const manager = await member(s, 'MANAGER');
      await setStore(staffMember, s.shop.storeId, { enabled: false }).expect(403);
      await setStore(other.shop.owner, s.shop.storeId, { enabled: false }).expect(404);
      await setStore(ops, s.shop.storeId, { enabled: false }).expect(403);
      await setStore(manager, s.shop.storeId, { minNoticeMinutes: 1441 }).expect(400);
      await setStore(manager, s.shop.storeId, { ordersPerWindow: 0 }).expect(400);
      await setStore(manager, s.shop.storeId, {}).expect(400);
      const changed = await setStore(manager, s.shop.storeId, {
        minNoticeMinutes: 600,
        ordersPerWindow: 2,
      }).expect(200);
      expect(changed.body.data).toMatchObject({
        allowed: true,
        enabled: true,
        minNoticeMinutes: 600,
        ordersPerWindow: 2,
        unavailableReason: null,
      });
      const earliest = (await windows(s.shop.storeId))[0]!;
      expect(Date.parse(earliest.startsAt) - Date.now()).toBeGreaterThanOrEqual(10 * HOUR - 60_000);
      expect(
        await prisma.auditLog.count({
          where: {
            action: 'merchant.store_later_orders_changed',
            resourceId: s.shop.storeId,
          },
        }),
      ).toBe(2);

      // The permission is the platform's: a store cannot give it, support cannot either.
      const path = `/api/v1/admin/store-types/${await restaurantType()}/markets/${s.geo.marketId}/later-orders`;
      await http().put(path).set(s.shop.owner).send({ allowed: true }).expect(403);
      await http()
        .put(path)
        .set(await world.staff('SUPPORT'))
        .send({ allowed: false })
        .expect(403);
      const types = await http().get('/api/v1/admin/store-types').set(superAdmin).expect(200);
      const restaurant = (
        types.body.data as {
          code: string;
          markets: { marketId: string; laterOrdersAllowed: boolean }[];
        }[]
      ).find((t) => t.code === 'RESTAURANT')!;
      expect(restaurant.markets.find((m) => m.marketId === s.geo.marketId)).toMatchObject({
        laterOrdersAllowed: true,
      });
    });
  });

  // ── the list of windows ─────────────────────────────────────────────────────

  describe('delivery windows (D-100, D-101, D-103, D-108)', () => {
    it('are one hour on the store’s clock, after the notice and within the days ahead', async () => {
      const s = await shop();
      const list = await windows(s.shop.storeId);
      const now = Date.now();
      for (const w of list) {
        expect(w.timeZone).toBe('Asia/Aden');
        expect(Date.parse(w.endsAt) - Date.parse(w.startsAt)).toBe(HOUR);
        expect(Date.parse(w.startsAt) - now).toBeGreaterThan(2 * HOUR - 60_000);
        // Aden is three hours ahead of UTC all year.
        expect(Number(w.localStart.slice(0, 2))).toBe(
          (new Date(w.startsAt).getUTCHours() + 3) % 24,
        );
        expect(w.localStart.endsWith(':00')).toBe(true);
        expect(Date.parse(w.startsAt) - Date.parse(w.cancellationDeadline)).toBe(2 * HOUR);
      }
      expect(new Set(list.map((w) => w.localDate)).size).toBeGreaterThanOrEqual(3);
      expect(Date.parse(list.at(-1)!.startsAt) - now).toBeLessThan(4 * 24 * HOUR);
    });

    it('follow opening hours past midnight', async () => {
      const s = await shop();
      await setHours(s, '18:00', '02:00');
      const starts = new Set((await windows(s.shop.storeId)).map((w) => w.localStart));
      expect([...starts].sort()).toEqual([
        '00:00',
        '01:00',
        '18:00',
        '19:00',
        '20:00',
        '21:00',
        '22:00',
        '23:00',
      ]);
    });

    it('leave out known closures, and can be chosen while the store is closed now', async () => {
      const s = await shop();
      const before = await windows(s.shop.storeId);
      const closedOne = before[5]!;
      await addClosure(s, closedOne.startsAt, closedOne.endsAt);
      const after = (await windows(s.shop.storeId)).map((w) => w.startsAt);
      expect(after).not.toContain(closedOne.startsAt);
      expect(after).toContain(before[6]!.startsAt);

      // Closed from now for five hours.
      await addClosure(s, new Date(Date.now() - 60_000), new Date(Date.now() + 5 * HOUR));
      const reopened = await windows(s.shop.storeId);
      expect(Date.parse(reopened[0]!.startsAt)).toBeGreaterThan(Date.now() + 5 * HOUR);
      const c = await eligible(await shop());
      const now = await quote(s, c, null);
      expect(now.res.body.error.code).toBe('STORE_CLOSED');
      const q = await quote(s, c, reopened[1]!.startsAt);
      expect(q.res.status).toBe(201);
      const placed = await place(c, q.res.body.data.quoteId, q.addressId).expect(201);
      // D-103: the store answers within 30 minutes of opening again.
      const order = await stored(placed.body.data.id as string);
      const wait = order.acceptanceDeadline!.getTime() - (Date.now() + 5 * HOUR);
      expect(Math.abs(wait - 30 * 60_000)).toBeLessThan(2 * 60_000);
    });

    it('a window that stopped being offered is refused at the quote and at placement', async () => {
      const s = await shop();
      const c = await eligible(s);
      const chosen = (await windows(s.shop.storeId, c.auth))[4]!;
      const q = await quote(s, c, chosen.startsAt);
      expect(q.res.status).toBe(201);
      expect(q.res.body.data).toMatchObject({
        deliveryWindow: { startsAt: chosen.startsAt, endsAt: chosen.endsAt },
        cancellationDeadline: chosen.cancellationDeadline,
      });
      await addClosure(s, chosen.startsAt, chosen.endsAt);
      const refused = await place(c, q.res.body.data.quoteId, q.addressId).expect(422);
      expect(refused.body.error.code).toBe('DELIVERY_WINDOW_UNAVAILABLE');
      const off = await quote(s, c, new Date(Date.parse(chosen.startsAt) + 60_000).toISOString());
      expect(off.res.body.error.code).toBe('DELIVERY_WINDOW_UNAVAILABLE');
      const soon = await quote(s, c, new Date(Math.ceil(Date.now() / HOUR) * HOUR).toISOString());
      expect(soon.res.body.error.code).toBe('DELIVERY_WINDOW_UNAVAILABLE');
    });

    it('a changed price asks for confirmation again and keeps the chosen window', async () => {
      const s = await shop();
      const c = await eligible(s);
      const chosen = (await windows(s.shop.storeId, c.auth))[4]!;
      const q = await quote(s, c, chosen.startsAt);
      await http()
        .patch(`/api/v1/merchant/stores/${s.shop.storeId}/products/${s.productId}`)
        .set(s.shop.owner)
        .send({ priceMinor: '130000' })
        .expect(200);
      const changed = await place(c, q.res.body.data.quoteId, q.addressId).expect(409);
      expect(changed.body.error.code).toBe('QUOTE_CHANGED');
      const fresh = await http()
        .get(`/api/v1/checkout/quotes/${changed.body.error.details[0].issue as string}`)
        .set(c.auth)
        .expect(200);
      expect(fresh.body.data.deliveryWindow.startsAt).toBe(chosen.startsAt);
      expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(1);
    });
  });

  // ── placement: capacity, cash and allowance ─────────────────────────────────

  describe('placement (D-107, D-111, D-112, D-113)', () => {
    it('the last places of a window go to exactly that many of parallel orders', async () => {
      const s = await shop();
      await setStore(s.shop.owner, s.shop.storeId, { ordersPerWindow: 2 }).expect(200);
      const startsAt = (await windows(s.shop.storeId))[3]!.startsAt;
      const ready = [];
      for (let i = 0; i < 5; i += 1) {
        const c = await eligible(s);
        const q = await quote(s, c, startsAt);
        ready.push({ c, quoteId: q.res.body.data.quoteId as string, addressId: q.addressId });
      }
      const results = await Promise.all(ready.map((r) => place(r.c, r.quoteId, r.addressId)));
      expect(results.map((r) => r.status).sort()).toEqual([201, 201, 422, 422, 422]);
      for (const r of results.filter((x) => x.status === 422)) {
        expect(r.body.error.code).toBe('DELIVERY_WINDOW_FULL');
      }
      expect((await windows(s.shop.storeId)).map((w) => w.startsAt)).not.toContain(startsAt);
      const full = await quote(s, await eligible(s), startsAt);
      expect(full.res.body.error.code).toBe('DELIVERY_WINDOW_FULL');

      // A cancelled order frees its place.
      const winner = results.findIndex((r) => r.status === 201);
      await cancel(ready[winner]!.c, results[winner]!.body.data.id as string).expect(200);
      expect((await windows(s.shop.storeId)).map((w) => w.startsAt)).toContain(startsAt);
    });

    it('cash for later needs a completed order, keeps the value limit and takes no card', async () => {
      const s = await shop();
      const fresh = await world.customer();
      const startsAt = (await windows(s.shop.storeId, fresh.auth))[2]!.startsAt;
      const first = await quote(s, fresh, startsAt);
      expect(first.res.body.error.code).toBe('CASH_LATER_ORDER_NOT_ELIGIBLE');

      const c = await eligible(s);
      await orders.setPolicy(superAdmin, 'payment.methods', 'MARKET', s.geo.marketId, {
        cashOnDelivery: true,
        card: true,
      });
      const q = await quote(s, c, startsAt, {});
      const card = await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId: q.addressId, paymentMethod: 'ONLINE', windowStartsAt: startsAt });
      expect(card.body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');

      await orders.setPolicy(
        await world.staff('FINANCE'),
        'customer.cash_value_limit',
        'MARKET',
        s.geo.marketId,
        {
          newMaxPayable: { amountMinor: '100', currency: 'YER' },
        },
      );
      const limited = await place(c, q.res.body.data.quoteId, q.addressId).expect(422);
      expect(limited.body.error.code).toBe('CASH_ORDER_VALUE_LIMIT');
    });

    it('later orders have their own allowance, apart from orders for now, both ways', async () => {
      const s = await shop();
      const c = await eligible(s);
      const list = await windows(s.shop.storeId, c.auth);
      await later(s, { customer: c, startsAt: list[2]!.startsAt });
      // D-112: an order for now is still possible, and it does not use the later allowance.
      await orders.placeOrder(s.shop, s.productId, { customer: c });
      const second = await quote(s, c, list[3]!.startsAt);
      const refused = await place(c, second.res.body.data.quoteId, second.addressId).expect(422);
      expect(refused.body.error.code).toBe('LATER_ORDER_LIMIT');
      // The now limit is still one: the open later order neither counts nor helps.
      const now = await quote(s, c, null);
      const nowRefused = await place(c, now.res.body.data.quoteId, now.addressId).expect(422);
      expect(nowRefused.body.error.code).toBe('CASH_ORDER_LIMIT');
    });

    it('parallel later orders of one customer: one; two when established', async () => {
      const s = await shop();
      const c = await eligible(s);
      const list = await windows(s.shop.storeId, c.auth);
      const a = await quote(s, c, list[2]!.startsAt);
      const b = await quote(s, c, list[3]!.startsAt);
      const results = await Promise.all([
        place(c, a.res.body.data.quoteId, a.addressId),
        place(c, b.res.body.data.quoteId, b.addressId),
      ]);
      expect(results.filter((r) => r.status === 201)).toHaveLength(1);
      expect(
        await prisma.order.count({ where: { customerId: c.userId, windowStart: { not: null } } }),
      ).toBe(1);

      await orders.setPolicy(ops, 'customer.cash_orders', 'MARKET', s.geo.marketId, {
        newActiveOrders: 1,
        establishedActiveOrders: 2,
        establishedAfterCompletedOrders: 1,
        minAccountAgeDays: 0,
      });
      await later(s, { customer: c, startsAt: list[4]!.startsAt });
      const third = await quote(s, c, list[5]!.startsAt);
      const refused = await place(c, third.res.body.data.quoteId, third.addressId).expect(422);
      expect(refused.body.error.code).toBe('LATER_ORDER_LIMIT');
    });
  });

  // ── the store's answer and the customer's view ──────────────────────────────

  describe('acceptance, status and reads (D-103, D-109, D-116)', () => {
    it('answer within 30 minutes, a reminder before; every party reads the window', async () => {
      const s = await shop();
      const { c, orderId, order, startsAt } = await later(s);
      expect(order).toMatchObject({
        customerStatus: 'WAITING_FOR_STORE',
        customerCanCancel: true,
        deliveryWindow: { startsAt, timeZone: 'Asia/Aden' },
      });
      const row = await stored(orderId);
      expect(row.acceptanceDeadline!.getTime() - row.placedAt!.getTime()).toBe(30 * 60_000);
      expect(row.reminderAt!.getTime() - row.placedAt!.getTime()).toBe(3 * 60_000);
      expect(row.cancellationDeadline!.getTime()).toBe(Date.parse(startsAt) - 2 * HOUR);
      expect(row.travelAllowanceMinutes).toBe(30);

      const waiting = await http()
        .get('/api/v1/merchant/orders/waiting')
        .set(s.shop.owner)
        .expect(200);
      expect(waiting.body.data[0]).toMatchObject({ orderId, deliveryWindow: { startsAt } });
      expect(Date.parse(waiting.body.data[0].startBy)).toBe(Date.parse(startsAt) - 45 * 60_000);

      await merchant(s, orderId, 'accept').expect(200);
      expect(await view(c, orderId)).toMatchObject({
        status: 'ACCEPTED',
        customerStatus: 'SCHEDULED',
        customerCanCancel: true,
      });
      const listed = await http().get('/api/v1/orders').set(c.auth).expect(200);
      expect(listed.body.data[0]).toMatchObject({
        customerStatus: 'SCHEDULED',
        deliveryWindow: { startsAt },
      });
      const upcoming = await http()
        .get(`/api/v1/merchant/orders/upcoming?storeId=${s.shop.storeId}`)
        .set(s.shop.owner)
        .expect(200);
      expect(upcoming.body.data).toEqual([
        expect.objectContaining({ id: orderId, customerStatus: 'SCHEDULED' }),
      ]);
      const detail = await http()
        .get(`/api/v1/merchant/orders/${orderId}`)
        .set(s.shop.owner)
        .expect(200);
      expect(detail.body.data.cancellationDeadline).toBe(row.cancellationDeadline!.toISOString());
      const staffView = await http().get(`/api/v1/admin/orders/${orderId}`).set(ops).expect(200);
      expect(staffView.body.data.deliveryWindow.startsAt).toBe(startsAt);
      const filtered = await http()
        .get(`/api/v1/admin/orders?later=true&storeId=${s.shop.storeId}`)
        .set(ops)
        .expect(200);
      expect(filtered.body.data.items.map((i: { id: string }) => i.id)).toEqual([orderId]);
    });

    it('an order for now is unchanged: no window, same deadlines, ready pulls dispatch', async () => {
      const s = await shop();
      await orders.setPolicy(ops, 'dispatch.timing', 'MARKET', s.geo.marketId, {
        leadTimeMinutes: 5,
        offerTtlSeconds: 45,
        locationMaxAgeSeconds: 120,
      });
      const { customer, orderId } = await orders.placeOrder(s.shop, s.productId);
      const row = await stored(orderId);
      expect(row.acceptanceDeadline!.getTime() - row.placedAt!.getTime()).toBe(8 * 60_000);
      expect(row.windowStart).toBeNull();
      await merchant(s, orderId, 'accept').expect(200);
      expect(await view(customer, orderId)).toMatchObject({
        customerStatus: 'BEING_PREPARED',
        deliveryWindow: null,
        customerCanCancel: false,
      });
      await cancel(customer, orderId).expect(403);
      await merchant(s, orderId, 'start-preparing').expect(200);
      await merchant(s, orderId, 'ready').expect(200);
      const delivery = (await stored(orderId)).deliveries[0]!;
      expect(delivery.dispatchAt.getTime()).toBeLessThanOrEqual(Date.now());
    });

    it('no answer by the deadline expires it, and a late accept is refused', async () => {
      const s = await shop();
      const { c, orderId } = await later(s);
      // Long overdue: the sweep takes the oldest first, up to 100, and other suites leave some.
      await asOwner(
        `UPDATE orders SET acceptance_deadline = now() - interval '1 year' WHERE id = $1`,
        [orderId],
      );
      const late = await merchant(s, orderId, 'accept').expect(409);
      expect(late.body.error.code).toBe('ACCEPTANCE_DEADLINE_PASSED');
      await lifecycle.expireDue();
      const row = await stored(orderId);
      expect(row.status).toBe('EXPIRED');
      expect(row.payments[0]!.status).toBe('VOIDED');
      expect(row.deliveries).toEqual([]);
      expect((await view(c, orderId)).customerStatus).toBe('STORE_DID_NOT_RESPOND');
    });
  });

  // ── cancellation and preparation ────────────────────────────────────────────

  describe('cancellation and preparation (D-104, D-109)', () => {
    async function offerCode(s: Shop) {
      await orders.setPolicy(
        await world.staff('FINANCE'),
        'promotions.limits',
        'MARKET',
        s.geo.marketId,
        {
          maxOfferRateBps: 5000,
          maxOfferDays: 60,
          maxOfferAmount: { amountMinor: '10000000', currency: 'YER' },
        },
      );
      const base = `/api/v1/merchant/stores/${s.shop.storeId}/offers`;
      const post = (path: string, body: object) =>
        http().post(path).set(s.shop.owner).set('Idempotency-Key', key()).send(body);
      const draft = await post(base, {
        name: 'Store offer',
        discountType: 'FIXED',
        amountMinor: '10000',
        startsAt: new Date(Date.now() - 60_000).toISOString(),
        endsAt: new Date(Date.now() + 30 * 24 * HOUR).toISOString(),
      }).expect(201);
      await post(`${base}/${draft.body.data.id as string}/activate`, {
        expectedVersion: 0,
      }).expect(200);
    }

    const redemption = (orderId: string) =>
      prisma.promotionRedemption.findFirstOrThrow({ where: { orderId } });

    it('before acceptance: free, cash voided and the discount released', async () => {
      const s = await shop();
      await offerCode(s);
      const { c, orderId, order } = await later(s);
      expect(order.discount.amountMinor).toBe('10000');
      await cancel(c, orderId).expect(200);
      const row = await stored(orderId);
      expect(row.status).toBe('CANCELLED');
      expect(row.payments[0]!.status).toBe('VOIDED');
      expect((await redemption(orderId)).status).toBe('RELEASED');
    });

    it('after acceptance, until the deadline: delivery closed, courier released, in one change', async () => {
      const s = await shop();
      await offerCode(s);
      const courier = await world.courier(ops, s.geo.cityId, { online: true, location: near });
      const { c, orderId } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      // The search time comes while cancelling is still free (test clock).
      await moveWindow(orderId, 40, 30);
      await asOwner(`UPDATE deliveries SET dispatch_at = now() WHERE order_id = $1`, [orderId]);
      const delivery = (await stored(orderId)).deliveries[0]!;
      await dispatch.startDue(delivery.id);
      const offer = await prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: delivery.id, status: 'PENDING' },
      });
      const offered = await http().get('/api/v1/courier/offers/current').set(courier.auth);
      expect(offered.body.data.deliveryWindow.startsAt).toBeDefined();
      await http()
        .post(`/api/v1/courier/offers/${offer.id}/accept`)
        .set(courier.auth)
        .set('Idempotency-Key', key())
        .send({})
        .expect(200);
      const current = await http()
        .get('/api/v1/courier/deliveries/current')
        .set(courier.auth)
        .expect(200);
      expect(current.body.data.deliveryWindow.timeZone).toBe('Asia/Aden');

      await cancel(c, orderId).expect(200);
      const row = await stored(orderId);
      expect(row.status).toBe('CANCELLED');
      expect(row.closedReason).toBe('CUSTOMER_REQUEST');
      expect(row.payments[0]!.status).toBe('VOIDED');
      expect((await redemption(orderId)).status).toBe('RELEASED');
      expect(row.deliveries[0]!.status).toBe('CANCELLED');
      expect(row.deliveries[0]!.history.find((h) => h.toStatus === 'CANCELLED')!.actorType).toBe(
        'CUSTOMER',
      );
      expect(
        await prisma.deliveryAssignment.count({
          where: { deliveryId: delivery.id, status: 'ACTIVE' },
        }),
      ).toBe(0);
      // The courier can no longer act on it.
      await http()
        .post(`/api/v1/courier/deliveries/${delivery.id}/arrived`)
        .set(courier.auth)
        .set('Idempotency-Key', key())
        .send({})
        .expect((r) => expect([404, 409]).toContain(r.status));
    });

    it('nothing is prepared before the deadline; after it, preparing and no cancelling', async () => {
      const s = await shop();
      const { c, orderId } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      const early = await merchant(s, orderId, 'start-preparing').expect(409);
      expect(early.body.error.code).toBe('PREPARATION_TOO_EARLY');
      // The database refuses it too.
      await expect(
        prisma.$executeRaw`UPDATE orders SET status = 'PREPARING', version = version + 1
                            WHERE id = ${orderId}::uuid`,
      ).rejects.toThrow(/too early/);
      await expect(
        prisma.$executeRaw`UPDATE orders SET window_start = window_start + interval '1 hour'
                            WHERE id = ${orderId}::uuid`,
      ).rejects.toThrow(/immutable/);

      await moveWindow(orderId, 90, -1);
      const late = await cancel(c, orderId).expect(409);
      expect(late.body.error.code).toBe('CANCELLATION_DEADLINE_PASSED');
      expect((await view(c, orderId)).customerCanCancel).toBe(false);
      await merchant(s, orderId, 'start-preparing').expect(200);
      expect((await view(c, orderId)).customerStatus).toBe('BEING_PREPARED');
      await cancel(c, orderId).expect(403);
    });

    it('accept against cancel, and cancel against start preparing: never both half done', async () => {
      const s = await shop();
      for (let i = 0; i < 4; i += 1) {
        const { c, orderId } = await later(s);
        const [accept, cancelled] = await Promise.all([
          merchant(s, orderId, 'accept'),
          cancel(c, orderId),
        ]);
        // The cancellation always lands: before the answer, or after it while still free.
        expect(cancelled.status).toBe(200);
        expect([200, 409]).toContain(accept.status);
        const row = await stored(orderId);
        expect(row.status).toBe('CANCELLED');
        expect(row.payments[0]!.status).toBe('VOIDED');
        expect(row.deliveries.every((d) => d.status === 'CANCELLED')).toBe(true);
        expect(row.deliveries).toHaveLength(accept.status === 200 ? 1 : 0);
      }
      const { c, orderId } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      const [start, cancelled] = await Promise.all([
        merchant(s, orderId, 'start-preparing'),
        cancel(c, orderId),
      ]);
      expect(cancelled.status).toBe(200);
      expect(start.status).toBe(409);
      expect((await stored(orderId)).status).toBe('CANCELLED');
    });

    it('cancel against the courier’s pickup: after the deadline only the pickup happens', async () => {
      const s = await shop();
      const courier = await world.courier(ops, s.geo.cityId, { online: true, location: near });
      const { c, orderId } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      await moveWindow(orderId, 40, -1);
      await asOwner(`UPDATE deliveries SET dispatch_at = now() WHERE order_id = $1`, [orderId]);
      const delivery = (await stored(orderId)).deliveries[0]!;
      await dispatch.startDue(delivery.id);
      const offer = await prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: delivery.id, status: 'PENDING' },
      });
      const act = (path: string) =>
        http().post(path).set(courier.auth).set('Idempotency-Key', key()).send({});
      await act(`/api/v1/courier/offers/${offer.id}/accept`).expect(200);
      await merchant(s, orderId, 'start-preparing').expect(200);
      await merchant(s, orderId, 'ready').expect(200);
      await act(`/api/v1/courier/deliveries/${delivery.id}/arrived`).expect(200);
      const [pickedUp, cancelled] = await Promise.all([
        act(`/api/v1/courier/deliveries/${delivery.id}/picked-up`),
        cancel(c, orderId),
      ]);
      expect(pickedUp.status).toBe(200);
      expect([403, 409]).toContain(cancelled.status);
      const row = await stored(orderId);
      expect(row.deliveries[0]!.status).toBe('PICKED_UP');
      expect(row.payments[0]!.status).toBe('EXPECTED');
      expect(row.status).not.toBe('CANCELLED');
    });

    it('others cannot cancel it, and support still can after the deadline', async () => {
      const s = await shop();
      const { orderId } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      await cancel(await world.customer(), orderId).expect(404);
      await moveWindow(orderId, 90, -1);
      await http()
        .post(`/api/v1/admin/orders/${orderId}/cancel`)
        .set(await world.staff('SUPPORT'))
        .set('Idempotency-Key', key())
        .send({
          reasonCode: 'CUSTOMER_ASKED_SUPPORT',
          note: 'Called to cancel',
          inventory: 'RELEASE',
        })
        .expect(200);
      expect((await stored(orderId)).deliveries[0]!.status).toBe('CANCELLED');
    });
  });

  // ── dispatch, closures and staff ────────────────────────────────────────────

  describe('courier search, closures and the staff list (D-108, D-110, D-116)', () => {
    it('searches from travel plus lead before the window; "ready" does not pull it earlier', async () => {
      const s = await shop();
      const { orderId, startsAt } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      const delivery = (await stored(orderId)).deliveries[0]!;
      // Travel 30 minutes and this market's lead of 15.
      expect(delivery.dispatchAt.getTime()).toBe(Date.parse(startsAt) - 45 * 60_000);
      await dispatch.startDue(delivery.id);
      expect((await stored(orderId)).deliveries[0]!.status).toBe('PENDING');

      await moveWindow(orderId, 90, -1);
      await merchant(s, orderId, 'start-preparing').expect(200);
      await merchant(s, orderId, 'ready').expect(200);
      const ready = (await stored(orderId)).deliveries[0]!;
      expect(ready.dispatchAt).toEqual(delivery.dispatchAt);
      expect(ready.status).toBe('PENDING');

      // Its time comes: the search starts as for any delivery.
      await asOwner(`UPDATE deliveries SET dispatch_at = now() WHERE order_id = $1`, [orderId]);
      await dispatch.startDue(delivery.id);
      expect((await stored(orderId)).deliveries[0]!.status).toBe('SEARCHING');
    });

    it('a later closure or pause cancels nothing; the store and staff see the orders', async () => {
      const s = await shop();
      const { orderId, startsAt, order } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      const base = `/api/v1/merchant/orders/affected?storeId=${s.shop.storeId}`;
      const affected = async (from: string, to: string) =>
        (
          await http().get(`${base}&startsAt=${from}&endsAt=${to}`).set(s.shop.owner).expect(200)
        ).body.data.map((o: { id: string }) => o.id);
      const end = order.deliveryWindow.endsAt as string;
      expect(await affected(startsAt, end)).toEqual([orderId]);
      expect(await affected(end, new Date(Date.parse(end) + HOUR).toISOString())).toEqual([]);
      await http().get(`${base}&startsAt=${startsAt}`).set(s.shop.owner).expect(400);
      await http()
        .get(base)
        .set(await member(s, 'STAFF'))
        .expect(403);
      await http()
        .get(base)
        .set((await shop({ on: false })).shop.owner)
        .expect(404);
      expect(
        (await http().get(base).set(s.shop.owner).expect(200)).body.data.map(
          (o: { id: string }) => o.id,
        ),
      ).toEqual([orderId]);

      const attention = async () =>
        (
          await http().get('/api/v1/admin/orders/later-attention').set(ops).expect(200)
        ).body.data.items.find((i: { id: string }) => i.id === orderId);
      expect(await attention()).toBeUndefined();
      await addClosure(s, startsAt, end);
      expect((await stored(orderId)).status).toBe('ACCEPTED');
      expect((await attention()).issues).toEqual(['STORE_UNAVAILABLE']);
    });

    it('a restarted process still expires and searches: everything due is in the database', async () => {
      const s = await shop();
      const unanswered = await later(s);
      const accepted = await later(s);
      await merchant(s, accepted.orderId, 'accept').expect(200);
      await asOwner(
        `UPDATE orders SET acceptance_deadline = now() - interval '1 year' WHERE id = $1`,
        [unanswered.orderId],
      );
      await asOwner(`UPDATE deliveries SET dispatch_at = now() WHERE order_id = $1`, [
        accepted.orderId,
      ]);
      const restarted = await createTestApp();
      try {
        await restarted.get(OrderLifecycle).expireDue();
        const delivery = (await stored(accepted.orderId)).deliveries[0]!;
        await restarted.get(DispatchService).startDue(delivery.id);
      } finally {
        await restarted.close();
      }
      expect((await stored(unanswered.orderId)).status).toBe('EXPIRED');
      expect((await stored(accepted.orderId)).deliveries[0]!.status).toBe('SEARCHING');
    });

    it('lists the unanswered, the not started and the ones without a courier', async () => {
      const s = await shop();
      const issues = async (orderId: string) =>
        (
          await http().get('/api/v1/admin/orders/later-attention').set(ops).expect(200)
        ).body.data.items.find((i: { id: string }) => i.id === orderId)?.issues;
      const { orderId } = await later(s);
      expect(await issues(orderId)).toBeUndefined();
      await asOwner(`UPDATE orders SET reminder_at = now() WHERE id = $1`, [orderId]);
      expect(await issues(orderId)).toEqual(['UNANSWERED']);
      // A change waits for the customer: the store cannot answer yet (D-120).
      await asOwner(
        `INSERT INTO order_amendments (id, order_id, on_expiry, lines, unavailable_items,
           items_subtotal_minor, merchant_discount_minor, platform_discount_minor,
           commission_base_minor, commission_minor, delivery_fee_minor, service_fee_minor,
           tax_minor, exact_payable_minor, cash_rounding_minor, payable_minor, deadline_at)
         SELECT gen_random_uuid(), id, 'CANCEL', '[]', '[]', items_subtotal_minor,
                merchant_discount_minor, platform_discount_minor, commission_base_minor,
                commission_minor, delivery_fee_minor, service_fee_minor, tax_minor,
                exact_payable_minor, cash_rounding_minor, payable_minor, acceptance_deadline
           FROM orders WHERE id = $1`,
        [orderId],
      );
      expect(await issues(orderId)).toBeUndefined();
      await asOwner(`DELETE FROM order_amendments WHERE order_id = $1`, [orderId]);
      expect(await issues(orderId)).toEqual(['UNANSWERED']);
      await merchant(s, orderId, 'accept').expect(200);
      // Past the start-by moment, and past the time a courier should have left.
      await moveWindow(orderId, 20, -1);
      expect(await issues(orderId)).toEqual(['NOT_STARTED', 'NO_COURIER']);
      // The store phone follows D-121: Operations and Support, not Finance.
      for (const [role, visible] of [
        ['OPS_ADMIN', true],
        ['SUPPORT', true],
        ['FINANCE', false],
      ] as const) {
        const list = await http()
          .get('/api/v1/admin/orders/later-attention')
          .set(await world.staff(role))
          .expect(200);
        expect(list.body.data.storePhoneVisible).toBe(visible);
      }
      await http().get('/api/v1/admin/orders/later-attention').set(s.shop.owner).expect(403);
    });
  });

  // ── what the store is told (D-116, D-134) ───────────────────────────────────

  describe('the start and cancellation alerts of the portal', () => {
    type Alert = {
      notificationId: string;
      orderId: string;
      orderNumber: string;
      storeId: string;
      cancelledBy: string;
      deliveryWindow: { startsAt: string };
    };
    const cancelledFor = async (auth: Auth) =>
      (await http().get('/api/v1/merchant/orders/cancelled-alerts').set(auth).expect(200)).body
        .data as Alert[];
    const toStartFor = async (auth: Auth) =>
      (await http().get('/api/v1/merchant/orders/to-start').set(auth).expect(200)).body.data as {
        orderId: string;
        secondsToStart: number;
        startBy: string;
      }[];
    const dismiss = (auth: Auth, id: string) =>
      http().post(`/api/v1/me/notifications/${id}/read`).set(auth);

    /** A staff member of exactly these branches, invited by the owner. */
    async function staffOf(s: Shop, storeIds: string[]) {
      const email = `staff-${rand()}@example.test`;
      const inv = await http()
        .post(`/api/v1/merchant/merchants/${s.shop.merchantId}/invitations`)
        .set(s.shop.owner)
        .send({ email, role: 'STAFF', allBranches: false, storeIds })
        .expect(201);
      await http()
        .post('/api/v1/merchant-invitations/accept')
        .send({ token: inv.body.data.token, password: PASSWORD, displayName: 'Staff' })
        .expect(200);
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
        .expect(200);
      return { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    }

    const secondBranch = async (s: Shop) =>
      (
        await http()
          .post(`/api/v1/admin/merchants/${s.shop.merchantId}/stores`)
          .set(ops)
          .send({
            name: 'Second branch',
            kind: 'RESTAURANT',
            cityId: s.geo.cityId,
            addressText: 'Crater, Queen Arwa Street',
            location: { lat: 12.78, lng: 45.03 },
            deliveryMode: 'PLATFORM_ONLY',
            prepTimeMinutes: 15,
          })
          .expect(201)
      ).body.data.id as string;

    async function workers(count: number): Promise<TestingModule[]> {
      return Promise.all(
        Array.from({ length: count }, async () => {
          const module = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
          await module.init();
          return module;
        }),
      );
    }

    async function until(done: () => Promise<boolean>, ms = 30_000): Promise<void> {
      const end = Date.now() + ms;
      while (!(await done())) {
        if (Date.now() > end) throw new Error('Timed out');
        await new Promise((resolve) => setTimeout(resolve, 200));
      }
    }

    const cancelledEvent = async (orderId: string) =>
      prisma.outboxMessage.findFirstOrThrow({
        where: { aggregateId: orderId, eventType: 'order.cancelled' },
      });
    const records = (orderId: string) =>
      prisma.notification.findMany({
        where: {
          type: { in: ['ORDER_CANCELLED_BY_CUSTOMER', 'ORDER_CANCELLED_BY_SUPPORT'] },
          data: { path: ['orderId'], equals: orderId },
        },
      });

    it('tells the members who handle the branch when a customer or support cancels, once, until dismissed', async () => {
      const s = await shop();
      const second = await secondBranch(s);
      const here = await staffOf(s, [s.shop.storeId]);
      const elsewhere = await staffOf(s, [second]);
      const other = await shop({ on: false });
      const placedOnly = await later(s);
      const bySupport = await later(s);
      const { orderId, c } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      await merchant(s, bySupport.orderId, 'accept').expect(200);

      await emptyEventBacklog(prisma);
      const running = await workers(2);
      try {
        // Before acceptance the store is not alerted.
        await cancel(placedOnly.c, placedOnly.orderId).expect(200);
        await http()
          .post(`/api/v1/admin/orders/${bySupport.orderId}/cancel`)
          .set(ops)
          .set('Idempotency-Key', key())
          .send({
            reasonCode: 'CUSTOMER_ASKED_SUPPORT',
            note: 'The customer phoned.',
            inventory: 'RELEASE',
            expectedStatus: 'ACCEPTED',
          })
          .expect(200);
        await cancel(c, orderId).expect(200);

        // Every event is handled before anything is compared.
        await until(async () => {
          const events = await Promise.all(
            [placedOnly.orderId, bySupport.orderId, orderId].map(cancelledEvent),
          );
          const done = await prisma.processedMessage.count({
            where: {
              consumer: 'notifications.order.cancelled',
              messageId: { in: events.map((e) => e.id) },
            },
          });
          return done === 3;
        });
      } finally {
        await Promise.all(running.map((w) => w.close()));
      }

      const row = await stored(orderId);
      const alerts = await cancelledFor(here);
      expect(alerts.map((a) => [a.orderId, a.cancelledBy]).sort()).toEqual(
        [
          [bySupport.orderId, 'SUPPORT'],
          [orderId, 'CUSTOMER'],
        ].sort(),
      );
      const mine = alerts.filter((a) => a.orderId === orderId);
      expect(mine[0]).toMatchObject({
        orderId,
        storeId: s.shop.storeId,
        orderNumber: String(row.orderNumber),
        deliveryWindow: { startsAt: row.windowStart!.toISOString() },
      });
      expect((await cancelledFor(s.shop.owner)).map((a) => a.orderId).sort()).toEqual(
        [bySupport.orderId, orderId].sort(),
      );
      expect(await cancelledFor(elsewhere)).toEqual([]);
      expect(await cancelledFor(other.shop.owner)).toEqual([]);
      expect(await records(placedOnly.orderId)).toEqual([]);
      expect((await records(bySupport.orderId)).map((n) => [n.app, n.type])).toEqual([
        ['MERCHANT_WEB', 'ORDER_CANCELLED_BY_SUPPORT'],
        ['MERCHANT_WEB', 'ORDER_CANCELLED_BY_SUPPORT'],
      ]);
      // The owner and the branch's staff member, in the portal; nothing to push to.
      const written = await records(orderId);
      expect(written.map((n) => n.app)).toEqual(['MERCHANT_WEB', 'MERCHANT_WEB']);
      const inApp = await http().get('/api/v1/me/notifications').set(here).expect(200);
      expect(inApp.body.data.items).toContainEqual(
        expect.objectContaining({
          type: 'ORDER_CANCELLED_BY_CUSTOMER',
          data: expect.objectContaining({ orderId, storeId: s.shop.storeId }),
        }),
      );

      // Dismissing is per member, and stays.
      await dismiss(here, mine[0]!.notificationId).expect(200);
      expect((await cancelledFor(here)).map((a) => a.orderId)).toEqual([bySupport.orderId]);
      expect(await cancelledFor(s.shop.owner)).toHaveLength(2);
      await dismiss(elsewhere, mine[0]!.notificationId).expect(404);

      const customer = await world.customer();
      await http().get('/api/v1/merchant/orders/cancelled-alerts').set(customer.auth).expect(403);
      await http().get('/api/v1/merchant/orders/cancelled-alerts').expect(401);
    }, 90_000);

    it('writes it once however often the event is delivered, and hides it from a removed branch', async () => {
      const s = await shop();
      const second = await secondBranch(s);
      const staff = await staffOf(s, [s.shop.storeId]);
      const { orderId, c } = await later(s);
      await merchant(s, orderId, 'accept').expect(200);
      await cancel(c, orderId).expect(200);

      const m = await cancelledEvent(orderId);
      const event: IntegrationEventJob = {
        messageId: m.id,
        eventType: m.eventType,
        aggregateType: m.aggregateType,
        aggregateId: m.aggregateId,
        aggregateVersion: String(m.aggregateVersion),
        payload: m.payload as Record<string, unknown>,
        headers: {},
        occurredAt: m.createdAt.toISOString(),
      };
      const recorder = new NotificationRecorder(
        new EventHandlerRegistry(),
        app.get(OrderParties, { strict: false }),
        new OutboxWriter(),
        new TicketParties(prisma),
        app.get(MerchantQueries, { strict: false }),
      );
      const record = () => prisma.$transaction((tx) => recorder.record(event, tx));
      await record();
      expect(await record()).toEqual([]);
      expect(await records(orderId)).toHaveLength(2);
      expect(await cancelledFor(staff)).toHaveLength(1);

      // The staff member is moved to another branch: the old record shows them nothing.
      await prisma.merchantMemberStore.updateMany({
        where: { storeId: s.shop.storeId },
        data: { storeId: second },
      });
      expect(await cancelledFor(staff)).toEqual([]);
    });

    it('lists accepted orders when they are due to start, until started or cancelled', async () => {
      const s = await shop();
      const second = await secondBranch(s);
      const elsewhere = await staffOf(s, [second]);
      const { orderId } = await later(s);
      const unaccepted = await later(s);
      const mine = async () =>
        (await toStartFor(s.shop.owner)).filter((o) =>
          [orderId, unaccepted.orderId].includes(o.orderId),
        );
      await merchant(s, orderId, 'accept').expect(200);
      expect(await mine()).toEqual([]); // hours away

      const row = await stored(orderId);
      const ahead = row.travelAllowanceMinutes! + row.prepTimeMinutes;
      // Due in ten minutes: listed ahead of time, with the seconds left.
      await moveWindow(orderId, ahead + 10, -1);
      await moveWindow(unaccepted.orderId, ahead - 5, -1);
      const soon = await mine();
      expect(soon.map((o) => o.orderId)).toEqual([orderId]); // not the unanswered one
      expect(soon[0]!.secondsToStart).toBeGreaterThan(9 * 60);
      expect(soon[0]!.secondsToStart).toBeLessThanOrEqual(10 * 60);
      const moved = await stored(orderId);
      expect(soon[0]!.startBy).toBe(
        new Date(moved.windowStart!.getTime() - ahead * 60_000).toISOString(),
      );

      await moveWindow(orderId, ahead - 1, -5);
      expect((await mine())[0]!.secondsToStart).toBe(0);
      expect(await toStartFor(elsewhere)).toEqual([]);

      await merchant(s, orderId, 'start-preparing').expect(200);
      expect(await mine()).toEqual([]);
      await http().get('/api/v1/merchant/orders/to-start').expect(401);
    });
  });
});
