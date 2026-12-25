import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SEC-004, ASVS 2.4.1: what one account may create in an hour, counted in PostgreSQL, and how
 * many changing requests it may make in a minute, counted in Redis. Limits are lowered on the
 * running app's configuration for each case.
 */
describe('Per-account limits (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let env: AppEnv;
  let defaults: AppEnv;
  let world: ReturnType<typeof marketplace>;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  let ops: Auth;

  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const post = (auth: Auth, path: string, body: object = {}, idempotencyKey = key()) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', idempotencyKey).send(body);
  const statuses = (responses: { status: number }[]) =>
    responses.map((r) => r.status).sort((a, b) => a - b);

  const ticket = () => ({ category: 'OTHER', subject: 'Something is wrong', body: 'Please look' });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    env = app.get<AppEnv>(APP_ENV);
    defaults = { ...env };
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    priced = await ordering(world).pricedShop(ops);
  });

  afterEach(() => {
    Object.assign(env, defaults);
  });

  afterAll(async () => {
    await app.close();
  });

  it('limits the orders of one customer; a retried request uses up nothing', async () => {
    env.ACCOUNT_ORDERS_PER_HOUR = 1;
    const customer = await world.customer();
    const prepare = async () => {
      await post(customer.auth, '/cart/items', {
        storeId: priced.shop.storeId,
        productId: priced.productId,
        quantity: 1,
        replaceCart: true,
      }).expect(201);
      const address = await post(customer.auth, '/me/addresses', {
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Near the old market',
        location: CRATER,
        marketId: priced.geo.marketId,
      }).expect(201);
      const addressId = address.body.data.id as string;
      const quote = await post(customer.auth, '/checkout/quote', {
        addressId,
        paymentMethod: 'CASH',
      }).expect(201);
      return { addressId, quoteId: quote.body.data.quoteId as string, paymentMethod: 'CASH' };
    };

    const first = await prepare();
    const firstKey = key();
    const placed = await post(customer.auth, '/orders', first, firstKey).expect(201);
    // The answer was lost on the way: the same request again gives the same order.
    const replay = await post(customer.auth, '/orders', first, firstKey).expect(201);
    expect(replay.body.data.id).toBe(placed.body.data.id);
    await post(customer.auth, `/orders/${placed.body.data.id}/cancel`).expect(200);

    const second = await prepare();
    const refused = await post(customer.auth, '/orders', second).expect(429);
    expect(refused.body.error.code).toBe('ORDER_HOURLY_LIMIT');
    await expect(prisma.order.count({ where: { customerId: customer.userId } })).resolves.toBe(1);

    // The refusal stored nothing under its key: with room again the same request goes through.
    env.ACCOUNT_ORDERS_PER_HOUR = 2;
    await post(customer.auth, '/orders', second).expect(201);
  });

  it('limits new support tickets per account, also when they arrive together', async () => {
    env.ACCOUNT_SUPPORT_TICKETS_PER_HOUR = 2;
    const customer = await world.customer();
    const keys = Array.from({ length: 5 }, key);
    const responses = await Promise.all(
      keys.map((k) => post(customer.auth, '/support/tickets', ticket(), k)),
    );
    expect(statuses(responses)).toEqual([201, 201, 429, 429, 429]);
    expect(responses.find((r) => r.status === 429)!.body.error.code).toBe('SUPPORT_HOURLY_LIMIT');
    const accepted = responses.findIndex((r) => r.status === 201);
    await post(customer.auth, '/support/tickets', ticket(), keys[accepted]).expect(201);

    const other = await world.customer();
    await post(other.auth, '/support/tickets', ticket()).expect(201);
  });

  it('limits support replies per account across its tickets', async () => {
    const customer = await world.customer();
    const open = async () =>
      (await post(customer.auth, '/support/tickets', ticket()).expect(201)).body.data.id as string;
    const tickets = [await open(), await open()];
    // The two opening messages count too.
    env.ACCOUNT_SUPPORT_MESSAGES_PER_HOUR = 4;
    const responses = await Promise.all(
      [0, 1, 0, 1, 0].map((i) =>
        post(customer.auth, `/support/tickets/${tickets[i]}/messages`, { body: 'Any news?' }),
      ),
    );
    expect(statuses(responses)).toEqual([201, 201, 429, 429, 429]);
    expect(responses.find((r) => r.status === 429)!.body.error.code).toBe('SUPPORT_HOURLY_LIMIT');
  });

  it('limits uploads per account, also when they arrive together', async () => {
    env.ACCOUNT_UPLOADS_PER_HOUR = 2;
    const courier = await world.courier(ops, priced.geo.cityId);
    const start = () =>
      http()
        .post('/api/v1/files/uploads')
        .set(courier.auth)
        .send({ purpose: 'COURIER_DOCUMENT', contentType: 'application/pdf', sizeBytes: 100 });
    const responses = await Promise.all(Array.from({ length: 5 }, start));
    expect(statuses(responses)).toEqual([201, 201, 429, 429, 429]);
    expect(responses.find((r) => r.status === 429)!.body.error.code).toBe('UPLOAD_HOURLY_LIMIT');
    await expect(prisma.storedFile.count({ where: { ownerId: courier.userId } })).resolves.toBe(2);
  });

  it('limits the changing requests of one account, not its reads and not other accounts', async () => {
    const customer = await world.customer();
    const other = await world.customer();
    env.ACCOUNT_WRITES_PER_MINUTE = 3;
    const write = (auth: Auth) => post(auth, '/cart/items', { quantity: 0 });
    const responses = await Promise.all(Array.from({ length: 6 }, () => write(customer.auth)));
    // Three reach validation; the rest are stopped first.
    expect(statuses(responses)).toEqual([400, 400, 400, 429, 429, 429]);
    const refused = responses.find((r) => r.status === 429)!;
    expect(refused.body.error.code).toBe('RATE_LIMITED');
    expect(Number(refused.headers['retry-after'])).toBeGreaterThan(0);

    await http().get('/api/v1/cart').set(customer.auth).expect(200);
    await write(other.auth).expect(400);
  });
});
