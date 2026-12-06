import type { INestApplication } from '@nestjs/common';
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { resolve } from 'node:path';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

const apiRoot = resolve(import.meta.dirname, '../..');

/** Runs the real development seed (prisma/seed.ts) against the test database. */
function runSeed(env: Record<string, string | undefined> = {}): string {
  return execFileSync(process.execPath, ['--experimental-strip-types', 'prisma/seed.ts'], {
    cwd: apiRoot,
    env: { ...process.env, ...env },
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  });
}

/**
 * T-GEO-007: the Aden development seed is idempotent, adds history only when a value differs,
 * leaves a market that passes its own activation readiness, and lets a branch in Aden take a
 * priced cash quote. It refuses production.
 */
describe('Aden development seed (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses production', () => {
    expect(() => runSeed({ NODE_ENV: 'production' })).toThrow(/Refused: NODE_ENV=production/);
  });

  it('is idempotent and leaves an activation-ready Aden market', async () => {
    runSeed();
    const market = await prisma.market.findUniqueOrThrow({ where: { code: 'aden-yer' } });
    const counts = async () => ({
      fees: await prisma.pricingRule.count({ where: { marketId: market.id } }),
      commissions: await prisma.commissionRule.count({ where: { marketId: market.id } }),
      payouts: await prisma.courierPayoutRule.count({ where: { marketId: market.id } }),
      limits: await prisma.policyRevision.count({
        where: { key: 'courier.cash_limit', subjectId: market.id },
      }),
      zones: await prisma.serviceArea.count({ where: { city: { code: 'aden' } } }),
    });
    const before = await counts();
    expect(runSeed()).toContain('Nothing to add');
    expect(await counts()).toEqual(before);
    expect(market).toMatchObject({ status: 'ACTIVE', currencyCode: 'YER', countryCode: 'YE' });
    const fixtures = await prisma.pricingRule.findMany({ where: { marketId: market.id } });
    expect(fixtures.every((r) => r.fixture)).toBe(true); // never a production value
    const category = await prisma.commissionRule.findMany({
      where: { marketId: market.id, scope: 'CATEGORY', fixture: true },
      orderBy: { storeKind: 'asc' },
      select: { storeKind: true, rateBps: true },
    });
    expect(category).toEqual(
      expect.arrayContaining([
        { storeKind: 'RESTAURANT', rateBps: 1000 },
        { storeKind: 'GROCERY', rateBps: 500 },
      ]),
    );
    const payouts = await prisma.courierPayoutRule.findMany({ where: { marketId: market.id } });
    expect(payouts.length).toBeGreaterThan(0);
    expect(payouts.every((r) => r.fixture)).toBe(true);
    const readiness = await world
      .http()
      .get(`/api/v1/admin/geo/markets/${market.id}/readiness`)
      .set(ops)
      .expect(200);
    expect(readiness.body.data.ready).toBe(true);
  });

  it('a branch in Aden takes a priced cash quote in the Aden market', async () => {
    runSeed();
    const market = await prisma.market.findUniqueOrThrow({ where: { code: 'aden-yer' } });
    const city = await prisma.city.findUniqueOrThrow({ where: { code: 'aden' } });
    const shop = await world.merchantWithStore(ops, { marketId: market.id, cityId: city.id });
    const http = world.http;
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: cat.body.data.id, name: 'Zurbian', priceMinor: '200000' })
      .expect(201);
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: product.body.data.id, quantity: 1 })
      .expect(201);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(c.auth)
      .send({
        label: `Home ${randomUUID().slice(0, 4)}`,
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market',
        location: CRATER,
        marketId: await world.storeMarket(shop.storeId),
      })
      .expect(201);
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId: address.body.data.id, paymentMethod: 'CASH' })
      .expect(201);
    const row = await prisma.priceQuote.findUniqueOrThrow({
      where: { id: quote.body.data.quoteId },
    });
    expect([row.marketId, row.currency]).toEqual([market.id, 'YER']);
  });
});
