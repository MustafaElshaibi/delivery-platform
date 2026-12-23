import { execFileSync } from 'node:child_process';
import { setTimeout as sleep } from 'node:timers/promises';
import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import request from 'supertest';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * Plan §21.2 #13, disk full, for real (`pnpm disk-full:drill`; never part of another suite). The
 * data directory and the WAL are on two small memory filesystems of a throwaway PostgreSQL.
 * Filling the first makes writes fail while the server stays up; filling the second stops it.
 */
describe('PostgreSQL runs out of disk (real server)', () => {
  const holder = process.env.DISK_FULL_HOLDER!;
  const DATA_FILLER = '/var/lib/postgresql/filler';
  const WAL_FILLER = '/wal/filler';
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let storeId: string;
  let productId: string;
  let checkouts: Checkout[];
  const http = () => request(app.getHttpServer());

  interface Checkout {
    auth: Auth;
    userId: string;
    key: string;
    body: { quoteId: string; addressId: string; paymentMethod: 'CASH' };
  }

  /** Writes zeros until the filesystem refuses: `dd` ends with "No space left on device". */
  function fill(file: string): void {
    execFileSync('docker', [
      'exec',
      holder,
      'sh',
      '-c',
      `dd if=/dev/zero of=${file} bs=1M 2>/dev/null; dd if=/dev/zero of=${file}.rest bs=1k 2>/dev/null; true`,
    ]);
  }

  function free(file: string): void {
    execFileSync('docker', ['exec', holder, 'rm', '-f', file, `${file}.rest`]);
  }

  async function db<T>(run: (client: pg.Client) => Promise<T>): Promise<T> {
    const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    client.on('error', () => undefined); // the server may stop under it
    await client.connect();
    try {
      return await run(client);
    } finally {
      await client.end().catch(() => undefined);
    }
  }

  const count = (sql: string, values: unknown[] = []) =>
    db(async (client) => Number((await client.query<{ n: string }>(sql, values)).rows[0]!.n));

  /** Cart, address and quote: everything but the order itself. */
  async function checkout(): Promise<Checkout> {
    const customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId, productId, quantity: 1 })
      .expect(201);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(customer.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: await world.storeMarket(storeId),
      })
      .expect(201);
    const addressId = address.body.data.id as string;
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(customer.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    return {
      auth: customer.auth,
      userId: customer.userId,
      key: `k-${customer.userId}`,
      body: { quoteId: quote.body.data.quoteId as string, addressId, paymentMethod: 'CASH' },
    };
  }

  const place = (c: Checkout) =>
    http().post('/api/v1/orders').set(c.auth).set('Idempotency-Key', c.key).send(c.body);

  /** The public error envelope, with nothing of PostgreSQL or the code in it. */
  function expectCleanError(res: request.Response): void {
    expect([500, 503]).toContain(res.status);
    expect(Object.keys(res.body).sort()).toEqual(['error', 'meta', 'success']);
    expect(res.body.success).toBe(false);
    expect(['INTERNAL_ERROR', 'SERVICE_UNAVAILABLE']).toContain(res.body.error.code);
    expect(JSON.stringify(res.body)).not.toMatch(
      /space left|53100|prisma|postgres|relation|ECONN|\bat .+:\d+/i,
    );
  }

  /** Every order is whole: its lines, its history and its event were written with it. */
  async function expectNoPartialOrder(): Promise<void> {
    expect(
      await count(`SELECT count(*) AS n FROM orders o WHERE
        NOT EXISTS (SELECT 1 FROM order_items i WHERE i.order_id = o.id) OR
        NOT EXISTS (SELECT 1 FROM order_status_history h WHERE h.order_id = o.id) OR
        NOT EXISTS (SELECT 1 FROM outbox_messages m WHERE m.aggregate_id = o.id::text)`),
    ).toBe(0);
  }

  const ordersOf = (c: Checkout) =>
    count('SELECT count(*) AS n FROM orders WHERE customer_id = $1', [c.userId]);

  async function until(what: string, probe: () => Promise<boolean>, ms = 45_000): Promise<void> {
    const deadline = Date.now() + ms;
    while (!(await probe().catch(() => false))) {
      if (Date.now() > deadline) throw new Error(`Timed out waiting for ${what}`);
      await sleep(500);
    }
  }

  const ready = async () => (await http().get('/api/v1/health/ready')).status;

  beforeAll(async () => {
    await db((client) => client.query(`UPDATE countries SET status = 'ACTIVE' WHERE code = 'YE'`));
    app = await createTestApp();
    world = marketplace(app);
    const orders = ordering(world);
    const shop = await orders.pricedShop(await world.staff('OPS_ADMIN'));
    storeId = shop.shop.storeId;
    productId = shop.productId;
    checkouts = [];
    for (let i = 0; i < 80; i++) checkouts.push(await checkout());
  }, 180_000);

  afterAll(async () => {
    if (holder) {
      free(DATA_FILLER);
      free(WAL_FILLER);
    }
    await app?.close();
  });

  it('data disk full: a clean error, no partial order, and orders again once freed', async () => {
    fill(DATA_FILLER);

    // Pages with free room still take rows, so some orders may succeed before one cannot.
    let refused: Checkout | undefined;
    let placed = 0;
    for (const c of checkouts.splice(0, 70)) {
      const res = await place(c);
      if (res.status === 201) {
        placed++;
        continue;
      }
      expectCleanError(res);
      refused = c;
      break;
    }
    expect(refused).toBeDefined();
    expect(await ordersOf(refused!)).toBe(0);
    expect(await count('SELECT count(*) AS n FROM orders')).toBe(placed);
    await expectNoPartialOrder();

    // Truthful, not reassuring: the server is up and answers reads, and readiness asks no more.
    expect(await ready()).toBe(200);

    free(DATA_FILLER);
    await until('orders to be accepted again', async () => (await place(refused!)).status === 201);
    expect(await ordersOf(refused!)).toBe(1);
    await expectNoPartialOrder();
  });

  it('WAL disk full: the database stops, readiness says so, and it recovers', async () => {
    const before = await count('SELECT count(*) AS n FROM orders');
    fill(WAL_FILLER);
    // Write until the current WAL segment is used up: PostgreSQL cannot make the next and stops.
    await until('PostgreSQL to stop', () =>
      db(async (client) => {
        await client.query('CREATE TABLE IF NOT EXISTS drill_wal (filler text)');
        await client.query(
          `INSERT INTO drill_wal SELECT repeat(md5(g::text), 30) FROM generate_series(1, 20000) g`,
        );
      }).then(
        () => false,
        () => true,
      ),
    );
    await until('readiness to report the database down', async () => (await ready()) === 503);

    const c = checkouts[0]!;
    expectCleanError(await place(c));
    expect((await http().get('/api/v1/health/live')).status).toBe(200);

    free(WAL_FILLER);
    await until('readiness to recover', async () => (await ready()) === 200);
    await until('orders to be accepted again', async () => (await place(c)).status === 201);
    expect(await ordersOf(c)).toBe(1);
    expect(await count('SELECT count(*) AS n FROM orders')).toBe(before + 1);
    await expectNoPartialOrder();
  });
});
