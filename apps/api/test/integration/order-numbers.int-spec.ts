import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-ORDER-015 (D-078, ADR-0050) against the real API and PostgreSQL: every order gets a number
 * the database keeps unique and unchangeable, also when many are placed at once; older orders
 * get one from the migration; and the number gives no access to anything.
 */
describe('Order numbers (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  const http = () => world.http();

  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);
  const numberOf = async (orderId: string) =>
    (
      await prisma.order.findUniqueOrThrow({
        where: { id: orderId },
        select: { orderNumber: true },
      })
    ).orderNumber;

  /** The owner of the database (the runtime role cannot change tables). */
  async function asOwner<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      return await work(db);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await app.get(RedisService).ping();
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    priced = await orders.pricedShop(ops);
  });

  afterAll(async () => {
    await app.close();
  });

  const place = () => orders.placeOrder(priced.shop, priced.productId);

  it('gives a placed order eight digits and shows the same number everywhere it is read', async () => {
    const t = await place();
    expect(t.orderNumber).toMatch(/^[1-9]\d{7}$/);
    expect(String(await numberOf(t.orderId))).toBe(t.orderNumber);

    const mine = await get(t.customer.auth, '/orders').expect(200);
    expect(mine.body.data).toEqual([
      expect.objectContaining({ id: t.orderId, orderNumber: t.orderNumber }),
    ]);
    const one = await get(t.customer.auth, `/orders/${t.orderId}`).expect(200);
    expect(one.body.data.orderNumber).toBe(t.orderNumber);
    const board = await get(priced.shop.owner, `/merchant/orders?storeId=${priced.shop.storeId}`);
    expect(board.body.data).toContainEqual(
      expect.objectContaining({ id: t.orderId, orderNumber: t.orderNumber }),
    );
    const detail = await get(priced.shop.owner, `/merchant/orders/${t.orderId}`).expect(200);
    expect(detail.body.data.orderNumber).toBe(t.orderNumber);

    // Moving the order along keeps the number.
    await orders.merchant(priced.shop.owner, t.orderId, 'accept').expect(200);
    expect(String(await numberOf(t.orderId))).toBe(t.orderNumber);

    const ticket = await http()
      .post('/api/v1/support/tickets')
      .set(t.customer.auth)
      .set('Idempotency-Key', randomUUID())
      .send({ category: 'ORDER', subject: 'Where is it', body: 'Waiting', orderId: t.orderId })
      .expect(201);
    expect(ticket.body.data).toMatchObject({ orderId: t.orderId, orderNumber: t.orderNumber });
    const tickets = await get(t.customer.auth, '/support/tickets').expect(200);
    expect(tickets.body.data.items[0].orderNumber).toBe(t.orderNumber);
  });

  it('gives every one of many orders placed at once its own number', async () => {
    // Customers, carts and quotes are prepared first; only the placements race.
    const ready = [];
    for (let i = 0; i < 20; i += 1) {
      const customer = await world.customer();
      await http()
        .post('/api/v1/cart/items')
        .set(customer.auth)
        .send({ storeId: priced.shop.storeId, productId: priced.productId, quantity: 1 })
        .expect(201);
      const address = await http()
        .post('/api/v1/me/addresses')
        .set(customer.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market',
          location: { lat: 12.7855, lng: 45.0187 },
          marketId: priced.geo.marketId,
        })
        .expect(201);
      const addressId = address.body.data.id as string;
      const quote = await http()
        .post('/api/v1/checkout/quote')
        .set(customer.auth)
        .send({ addressId, paymentMethod: 'CASH' })
        .expect(201);
      ready.push({ customer, addressId, quoteId: quote.body.data.quoteId as string });
    }
    const results = await Promise.all(
      ready.map((r) =>
        http()
          .post('/api/v1/orders')
          .set(r.customer.auth)
          .set('Idempotency-Key', randomUUID())
          .send({ quoteId: r.quoteId, addressId: r.addressId, paymentMethod: 'CASH' }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(Array(20).fill(201));
    const numbers = results.map((r) => r.body.data.orderNumber as string);
    expect(new Set(numbers).size).toBe(20);
    for (const n of numbers) expect(n).toMatch(/^[1-9]\d{7}$/);
  });

  it('keeps the number unique and unchangeable in the database', async () => {
    const [a, b] = [await place(), await place()];
    const taken = Number(a.orderNumber);
    // The application's role cannot change it: the order snapshot guard.
    await expect(
      prisma.order.update({ where: { id: b.orderId }, data: { orderNumber: taken } }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.order.update({ where: { id: b.orderId }, data: { orderNumber: 12345678 } }),
    ).rejects.toThrow(/immutable/);

    // Even with the guard out of the way, a second order cannot take the number.
    await asOwner(async (db) => {
      await db.query('ALTER TABLE orders DISABLE TRIGGER orders_guard');
      await expect(
        db.query('UPDATE orders SET order_number = $1 WHERE id = $2', [taken, b.orderId]),
      ).rejects.toMatchObject({ constraint: 'orders_order_number_key' });
    });
    await asOwner(async (db) => {
      await db.query('ALTER TABLE orders DISABLE TRIGGER orders_guard');
      await expect(
        db.query('UPDATE orders SET order_number = 9999999 WHERE id = $1', [b.orderId]),
      ).rejects.toMatchObject({ constraint: 'orders_order_number_check' });
    });
    expect(String(await numberOf(b.orderId))).toBe(b.orderNumber);
  });

  it('scrambles the sequence one to one onto eight digits', async () => {
    const [row] = await prisma.$queryRaw<
      { total: bigint; distinct: bigint; min: number; max: number; neighbours: bigint }[]
    >`
      WITH sample AS (
        SELECT n, order_number_of(n) AS number FROM (
          SELECT generate_series(0, 49999)::bigint AS n
          UNION ALL SELECT generate_series(89950000, 89999999)::bigint
        ) s
      )
      SELECT count(*) AS total, count(DISTINCT number) AS distinct,
             min(number) AS min, max(number) AS max,
             (SELECT count(*) FROM sample a JOIN sample b ON b.n = a.n + 1
               WHERE abs(b.number - a.number) < 100) AS neighbours
        FROM sample`;
    expect(Number(row!.total)).toBe(100_000);
    expect(row!.distinct).toBe(row!.total);
    expect(row!.min).toBeGreaterThanOrEqual(10_000_000);
    expect(row!.max).toBeLessThanOrEqual(99_999_999);
    // Orders in a row do not get numbers close to each other (not a running count).
    expect(Number(row!.neighbours)).toBeLessThan(50);
    await expect(prisma.$queryRaw`SELECT order_number_of(90000000)`).rejects.toThrow(
      /out of range/,
    );
  });

  it('numbers the orders that existed before the migration', async () => {
    const before = [await place(), await place()];
    const migration = readFileSync(
      resolve(
        import.meta.dirname,
        '../../prisma/migrations/20270212100000_order_numbers/migration.sql',
      ),
      'utf8',
    );
    // Back to the schema without numbers, with real orders in it, then the migration itself; all
    // inside one transaction that is rolled back.
    await asOwner(async (db) => {
      await db.query('ALTER TABLE orders DROP COLUMN order_number');
      await db.query('DROP FUNCTION next_order_number(), order_number_of(bigint)');
      await db.query('DROP SEQUENCE order_number_seq');
      await db.query(migration);
      const { rows } = await db.query<{ total: string; distinct: string; bad: string }>(`
        SELECT count(*) AS total, count(DISTINCT order_number) AS distinct,
               count(*) FILTER (WHERE order_number IS NULL
                 OR order_number NOT BETWEEN 10000000 AND 99999999) AS bad
          FROM orders`);
      expect(Number(rows[0]!.total)).toBeGreaterThanOrEqual(before.length);
      expect(rows[0]!.distinct).toBe(rows[0]!.total);
      expect(rows[0]!.bad).toBe('0');
    });
    // The rollback left the numbers as they were.
    expect(String(await numberOf(before[0]!.orderId))).toBe(before[0]!.orderNumber);
  });

  it('gives no access: another customer or store cannot reach the order through its number', async () => {
    const t = await place();
    const other = await world.customer();
    const rival = await world.merchantWithStore(ops, priced.geo);

    // Routes take the order id; the number is not one.
    await get(t.customer.auth, `/orders/${t.orderNumber}`).expect(400);
    await get(other.auth, `/orders/${t.orderNumber}`).expect(400);
    await get(rival.owner, `/merchant/orders/${t.orderNumber}`).expect(400);
    // Knowing the id as well changes nothing.
    await get(other.auth, `/orders/${t.orderId}`).expect(404);
    await get(other.auth, `/orders/${t.orderId}/receipt`).expect(404);
    await get(rival.owner, `/merchant/orders/${t.orderId}`).expect(404);
    expect((await get(other.auth, '/orders').expect(200)).body.data).toEqual([]);
    const board = await get(rival.owner, `/merchant/orders?storeId=${rival.storeId}`).expect(200);
    await get(rival.owner, `/merchant/orders?storeId=${priced.shop.storeId}`).expect(404);
    expect(board.body.data).toEqual([]);
    // The search by number is for staff only.
    for (const auth of [other.auth, t.customer.auth, rival.owner, priced.shop.owner]) {
      await get(auth, `/admin/orders?q=${t.orderNumber}`).expect(403);
    }
    // A ticket cannot be opened on someone else's order by its number or its id.
    const ticket = (orderId: string) =>
      http()
        .post('/api/v1/support/tickets')
        .set(other.auth)
        .set('Idempotency-Key', randomUUID())
        .send({ category: 'ORDER', subject: 'Not mine', body: 'Not mine', orderId });
    await ticket(t.orderNumber).expect(400);
    await ticket(t.orderId).expect(404);
  });
});
