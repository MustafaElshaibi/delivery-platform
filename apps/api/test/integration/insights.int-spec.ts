import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-WEB-020: business figures of a market against real PostgreSQL. Orders and one delivery go
 * through the API and are then moved in time as the database owner. What a sale is, is covered by
 * store-sales.int-spec.ts (the same queries); who may call, by authorization-routes.int-spec.ts.
 */
describe('Insights for staff (real API + PostgreSQL)', () => {
  const DAY = 86_400_000;
  const MINUTE = 60_000;
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let owner: pg.Client;
  let ops: Auth;
  let finance: Auth;
  let market: string;
  /** Branch A in the first city, branch B in the second. */
  let a: { storeId: string; owner: Auth };
  let b: { storeId: string; owner: Auth };
  let cityA: string;
  let cityB: string;
  let courierId: string;
  let timeZone: string;
  const key = () => `k-${randomUUID()}`;

  const day = (daysAgo: number) =>
    new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date(Date.now() - daysAgo * DAY));
  const read = (
    report: 'sales' | 'delivery',
    query: Record<string, string> = {},
    auth: Auth = ops,
  ) =>
    world
      .http()
      .get(`/api/v1/admin/insights/${report}`)
      .query({ marketId: market, from: day(6), to: day(0), ...query })
      .set(auth);
  const data = async (...args: Parameters<typeof read>) =>
    (await read(...args).expect(200)).body.data;

  /** Runs one statement past the triggers that keep orders and histories immutable. */
  async function force(sql: string, values: unknown[]) {
    await owner.query('BEGIN');
    await owner.query("SET LOCAL session_replication_role = 'replica'");
    await owner.query(sql, values);
    await owner.query('COMMIT');
  }

  const end = (orderId: string, status: string, reason: string, placed: Date, minutes = 1) =>
    force(
      `UPDATE orders SET placed_at = $2, status = $3::"OrderStatus", closed_reason = $4,
              closed_at = $5 WHERE id = $1`,
      [orderId, placed, status, reason, new Date(placed.getTime() + minutes * MINUTE)],
    );

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    const http = world.http;
    const dispatch = app.get(DispatchService);

    const priced = await orders.pricedShop(ops);
    market = priced.geo.marketId;
    cityA = priced.geo.cityId;
    a = priced.shop;
    const other = await world.merchantWithStore(ops, priced.geo);
    b = other;
    const category = await http()
      .post(`/api/v1/merchant/stores/${b.storeId}/categories`)
      .set(b.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const productB = (
      await http()
        .post(`/api/v1/merchant/stores/${b.storeId}/products`)
        .set(b.owner)
        .send({ categoryId: category.body.data.id, name: 'Kofta', priceMinor: '120000' })
        .expect(201)
    ).body.data.id as string;
    await orders.setPolicy(ops, 'reviews.rules', 'MARKET', market, {
      enabled: true,
      windowDays: 14,
      editWindowHours: 24,
      minCountForAverage: 3,
      publicComments: true,
    });

    const now = Date.now();
    const at = (daysAgo: number, minutes = 0) => new Date(now - daysAgo * DAY + minutes * MINUTE);
    const [first, second, third] = [
      await world.customer(),
      await world.customer(),
      await world.customer(),
    ];
    const place = async (branch: 'a' | 'b', customer?: typeof first, quantity = 1) =>
      (
        await orders.placeOrder(
          branch === 'a' ? a : b,
          branch === 'a' ? priced.productId : productB,
          { quantity, ...(customer ? { customer } : {}) },
        )
      ).orderId;

    // One order all the way through the courier's hands, then reviewed.
    const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
    const courier = await world.courier(ops, cityA, { online: true, location: near });
    courierId = courier.userId;
    const offered = async (orderId: string) => {
      await orders.merchant(a.owner, orderId, 'accept').expect(200);
      const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
      await dispatch.startDue(delivery.id);
      const offer = await prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId: delivery.id, status: 'PENDING' },
      });
      return { deliveryId: delivery.id, offerId: offer.id };
    };
    const courierPost = (path: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/${path}`)
        .set(courier.auth)
        .set('Idempotency-Key', key())
        .send(body)
        .expect(200);
    const carried = await place('a', first);
    const { deliveryId, offerId } = await offered(carried);
    await courierPost(`offers/${offerId}/accept`);
    await courierPost(`deliveries/${deliveryId}/arrived`);
    await orders.merchant(a.owner, carried, 'start-preparing').expect(200);
    await orders.merchant(a.owner, carried, 'ready').expect(200);
    await courierPost(`deliveries/${deliveryId}/picked-up`);
    await courierPost(`deliveries/${deliveryId}/departed`);
    await courierPost(`deliveries/${deliveryId}/delivered`, { collectedMinor: '170000' });
    await http()
      .put(`/api/v1/orders/${carried}/review`)
      .set(first.auth)
      .set('Idempotency-Key', key())
      .send({ storeRating: 5, courierRating: 4 })
      .expect(200);
    await end(carried, 'COMPLETED', 'DELIVERED', at(0, -45), 40);
    for (const [status, minutes] of [
      ['SEARCHING', -40],
      ['ASSIGNED', -39],
      ['AT_STORE', -30],
      ['PICKED_UP', -25],
      ['DELIVERED', -10],
    ] as const) {
      await force(
        `UPDATE delivery_status_history SET created_at = $3
          WHERE delivery_id = $1 AND to_status = $2::"DeliveryStatus"`,
        [deliveryId, status, at(0, minutes)],
      );
    }
    // Declined by the only courier: still searching.
    const declined = await offered(await place('a'));
    await courierPost(`offers/${declined.offerId}/decline`);

    await end(await place('a', first), 'COMPLETED', 'DELIVERED', at(0, -30), 20);
    await end(await place('a'), 'CANCELLED', 'SUSPECTED_FRAUD', at(3));
    await end(await place('b', second), 'REJECTED', 'TOO_BUSY', at(0, -5));
    await end(await place('b', third, 3), 'COMPLETED', 'DELIVERED', at(1), 30);
    // The week before.
    await end(await place('b', second), 'COMPLETED', 'DELIVERED', at(8), 30);

    // The clocks stand near noon whenever this runs, so nothing falls across midnight.
    const offset = 12 - new Date(now).getUTCHours();
    timeZone = `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
    const city = await prisma.city.update({ where: { id: cityA }, data: { timezone: timeZone } });
    cityB = (
      await prisma.city.create({
        data: {
          code: `${city.code}-b`,
          nameAr: 'المكلا',
          nameEn: 'Mukalla',
          timezone: timeZone,
          marketId: market,
          regionId: city.regionId,
        },
      })
    ).id;
    await prisma.store.update({ where: { id: b.storeId }, data: { cityId: cityB } });
  }, 180_000);

  afterAll(async () => {
    await owner.end();
    await app.close();
  });

  it('adds up a market’s orders and sales beside the period before', async () => {
    const s = await data('sales');
    expect(s).toMatchObject({
      marketId: market,
      from: day(6),
      to: day(0),
      days: 7,
      timezone: timeZone,
      currency: { code: 'YER', exponent: 2 },
      current: {
        placed: 6,
        delivered: 3,
        rejected: 1,
        cancelled: 1,
        open: 1,
        salesMinor: '600000',
        averageOrderMinor: '200000',
      },
      previous: { placed: 1, delivered: 1, salesMinor: '120000' },
    });
    expect(s.byDay).toHaveLength(7);
    expect(s.byDay.map((d: { placed: number }) => d.placed)).toEqual([0, 0, 0, 1, 0, 1, 4]);
    expect(s.byHour).toHaveLength(24);
    expect(s.closures).toEqual([
      { status: 'CANCELLED', reason: 'SUSPECTED_FRAUD', count: 1 },
      { status: 'REJECTED', reason: 'TOO_BUSY', count: 1 },
    ]);
  });

  it('names the best stores and products, and the stores that lose orders', async () => {
    const s = await data('sales');
    expect(s.bestStores).toMatchObject([
      { storeId: b.storeId, placed: 2, delivered: 1, lost: 1, salesMinor: '360000' },
      { storeId: a.storeId, placed: 4, delivered: 2, lost: 0, salesMinor: '240000' },
    ]);
    expect(s.bestStores[0].storeName).not.toBe('');
    expect(s.lostStores).toMatchObject([{ storeId: b.storeId, lost: 1 }]);
    // The same name in two stores is two products.
    expect(s.products).toMatchObject([
      { storeId: b.storeId, name: 'Kofta', quantity: 3, salesMinor: '360000' },
      { storeId: a.storeId, name: 'Kofta', quantity: 2, salesMinor: '240000' },
    ]);
  });

  it('tells new customers from returning ones, within the selection', async () => {
    const { customers } = await data('sales');
    expect(customers).toEqual({
      current: { total: 5, new: 4, returning: 1, repeat: 1 },
      previous: { total: 1, new: 1, returning: 0, repeat: 0 },
    });
    expect((await data('sales', { storeId: a.storeId })).customers.current).toEqual({
      total: 3,
      new: 3,
      returning: 0,
      repeat: 1,
    });
  });

  it('narrows to a city or a branch', async () => {
    const inB = { placed: 2, delivered: 1, rejected: 1, salesMinor: '360000' };
    expect((await data('sales', { cityId: cityB })).current).toMatchObject(inB);
    expect((await data('sales', { storeId: b.storeId })).current).toMatchObject(inB);
    expect((await data('sales', { cityId: cityB, storeId: b.storeId })).previous.salesMinor).toBe(
      '120000',
    );
    const delivery = await data('delivery', { cityId: cityB });
    expect(delivery.current).toMatchObject({ deliveries: 0, offers: 0 });
    expect(delivery.couriers).toEqual([]);
  });

  it('a day in the past is whole, and the one before it is whole too', async () => {
    const s = await data('sales', { from: day(1), to: day(1) });
    expect(s.days).toBe(1);
    expect(s.current).toMatchObject({ placed: 1, salesMinor: '360000' });
    expect(s.previous.placed).toBe(0);
    expect(s.byDay).toHaveLength(1);
  });

  it('measures each part of a delivery', async () => {
    const d = await data('delivery');
    const one = (seconds: number) => ({ count: 1, medianSeconds: seconds, p90Seconds: seconds });
    expect(d.current).toEqual({
      deliveries: 2,
      delivered: 1,
      failed: 0,
      cancelled: 0,
      open: 1,
      escalated: expect.any(Number),
      offers: 2,
      accepted: 1,
      // 20, 30 and 40 minutes
      doorToDoor: { count: 3, medianSeconds: 1800, p90Seconds: 2280 },
      search: one(60),
      storeWait: one(300),
      ride: one(900),
    });
    expect(d.previous).toMatchObject({
      deliveries: 0,
      doorToDoor: { count: 1, medianSeconds: 1800 },
      ride: { count: 0, medianSeconds: null, p90Seconds: null },
    });
  });

  it('shows couriers, with ratings only for staff who may read reviews', async () => {
    const mine = {
      courierId,
      displayName: expect.stringMatching(/./),
      delivered: 1,
      failed: 0,
      offers: 2,
      accepted: 1,
      declined: 1,
      unanswered: 0,
      rideMedianSeconds: 900,
    };
    const seen = await data('delivery');
    expect(seen.courierCount).toBe(1);
    expect(seen.couriers).toEqual([{ ...mine, rating: { average: 4, count: 1 } }]);
    expect((await data('delivery', {}, finance)).couriers).toEqual([mine]);
  });

  it('counts so many days up to today on the clock of the selection', async () => {
    const ask = (query: Record<string, string>) =>
      world
        .http()
        .get('/api/v1/admin/insights/sales')
        .query({ marketId: market, ...query })
        .set(ops);
    const week = await ask({ days: '7', cityId: cityA }).expect(200);
    expect(week.body.data).toMatchObject({ from: day(6), to: day(0), days: 7, timezone: timeZone });
    // Exactly one way to say the period.
    for (const query of [{}, { from: day(3) }, { days: '7', from: day(3), to: day(0) }]) {
      const res = await ask(query as Record<string, string>).expect(400);
      expect(res.body.error.code).toBe('INSIGHTS_PERIOD_INVALID');
    }
    for (const days of ['0', '93', '1.5', 'week']) await ask({ days }).expect(400);
  });

  it('prints the same figures as a report, and audits each file', async () => {
    const ask = (path: string, query: Record<string, string>, auth = ops) =>
      world
        .http()
        .get(`/api/v1/admin/insights/${path}`)
        .query({ marketId: market, from: day(6), to: day(0), ...query })
        .set(auth);
    interface Table {
      title: string;
      columns: { key: string }[];
      rows: { cells: (string | null)[] }[];
      more?: boolean;
    }
    const paper = async (query: Record<string, string>, auth = ops) => {
      const { content } = (await ask('document', query, auth).expect(200)).body.data;
      const table = (title: string) => (content.tables as Table[]).find((t) => t.title === title)!;
      return {
        content,
        cells: (title: string) => table(title).rows.map((r) => r.cells),
        columns: (title: string) => table(title).columns.map((c) => c.key),
      };
    };
    const en = await paper({ language: 'en' });
    expect(en.cells('Sales')).toEqual([
      ['Sales', '6000.00', '1200.00'],
      ['Average order', '2000.00', '1200.00'],
      expect.anything(),
    ]);
    expect(en.cells('What became of the orders')[0]).toEqual(['All orders placed', '6', '1']);
    expect(en.cells('Why orders ended without delivery')).toEqual([
      ['Cancelled', 'Suspected fraud', '1'],
      ['Rejected by the store', 'Store too busy', '1'],
    ]);
    expect(en.cells('How long delivery takes')).toEqual([
      ['From order to door', '3', '30', '38', '30'],
      ['Finding a courier', '1', '1', '1', null],
      ['Courier waiting at the store', '1', '5', '5', null],
      ['From store to customer', '1', '15', '15', null],
    ]);
    expect(en.cells('Couriers')[0]!.slice(1)).toEqual([
      '1',
      '0',
      '2',
      '1',
      '1',
      '0',
      '15',
      '4.0 (1)',
    ]);
    expect(en.cells('By day').at(-1)).toEqual(['Total', '6', '3', '6000.00']);
    expect(en.cells('By hour')).toHaveLength(24);

    // Finance may not read reviews, so its report has no ratings.
    expect((await paper({ language: 'en' }, finance)).columns('Couriers')).not.toContain('rating');
    const ar = await paper({ language: 'ar', cityId: cityB, storeId: b.storeId });
    expect(ar.content.title).toBe('مؤشرات الأعمال');
    expect(ar.content.facts.map((f: { value: string }) => f.value)).toContain('المكلا');
    expect(ar.cells('المبيعات')[0]).toEqual(['المبيعات', '3600.00', '1200.00']);
    // A line for each of ninety days, and the total.
    expect((await paper({ language: 'en', from: day(89) })).cells('By day')).toHaveLength(91);

    for (const format of ['xlsx', 'docx', 'pdf']) {
      const file = await ask('document/file', { language: 'ar', format, from: day(89) })
        .buffer()
        .parse((res, done) => {
          const parts: Buffer[] = [];
          res.on('data', (part: Buffer) => parts.push(part));
          res.on('end', () => done(null, Buffer.concat(parts)));
        })
        .expect(200);
      expect((file.body as Buffer).toString('latin1', 0, 4)).toBe(
        format === 'pdf' ? '%PDF' : 'PK\u0003\u0004',
      );
    }
    const audits = await prisma.auditLog.findMany({
      where: {
        action: 'insights.report_exported',
        metadata: { path: ['marketId'], equals: market },
      },
    });
    expect(audits.map((x) => (x.metadata as { format: string }).format).sort()).toEqual([
      'docx',
      'pdf',
      'xlsx',
    ]);
    const support = await world.staff('SUPPORT');
    await ask('document', { language: 'en' }, support).expect(403);
    await ask('document/file', { language: 'en', format: 'pdf' }, support).expect(403);
  });

  it('refuses a period that is reversed, in the future, too long or not a date', async () => {
    const code = async (query: Record<string, string>) => {
      const res = await read('sales', query);
      return [res.status, res.body.error.code];
    };
    const invalid = [400, 'INSIGHTS_PERIOD_INVALID'];
    expect(await code({ from: day(1), to: day(2) })).toEqual(invalid);
    expect(await code({ to: day(-1) })).toEqual(invalid);
    expect(await code({ from: day(92) })).toEqual([400, 'INSIGHTS_PERIOD_TOO_LONG']);
    expect((await read('sales', { from: day(91) })).status).toBe(200);
    for (const from of ['yesterday', '2026-02-30', '2026-01-01T00:00:00Z']) {
      expect((await read('delivery', { from })).status).toBe(400);
    }
  });

  it('knows only cities and branches of the chosen market', async () => {
    const elsewhere = await world.geography(ops);
    const code = async (query: Record<string, string>) => {
      const res = await read('sales', query);
      return [res.status, res.body.error.code];
    };
    expect(await code({ marketId: randomUUID() })).toEqual([404, 'MARKET_NOT_FOUND']);
    expect(await code({ cityId: elsewhere.cityId })).toEqual([404, 'CITY_NOT_FOUND']);
    expect(await code({ marketId: elsewhere.marketId, storeId: a.storeId })).toEqual([
      404,
      'STORE_NOT_FOUND',
    ]);
    expect(await code({ cityId: cityA, storeId: b.storeId })).toEqual([404, 'STORE_NOT_FOUND']);
    const empty = await data('sales', { marketId: elsewhere.marketId });
    expect(empty.current).toMatchObject({ placed: 0, salesMinor: '0', averageOrderMinor: null });
    expect(empty.bestStores).toEqual([]);
  });
});
