import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import {
  CityQueries,
  MarketQueries,
  ServiceAreaQueries,
} from '../../src/modules/geo/geo.public.js';
import { MerchantQueries } from '../../src/modules/merchants/merchants.public.js';
import { PricingRulesService } from '../../src/modules/pricing/pricing.public.js';
import type { PricingContext } from '../../src/modules/pricing/pricing.public.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/**
 * T-PRICING-003 (D-011): versioned delivery-fee and commission rules with scope precedence,
 * immutability enforced by PostgreSQL, and no development fixtures in production.
 */
describe('Pricing rules (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let finance: Auth;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: { merchantId: string; storeId: string };
  let context: PricingContext;
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    context = {
      storeId: shop.storeId,
      merchantId: shop.merchantId,
      serviceAreaId: geo.areaId,
      cityId: geo.cityId,
      marketId: geo.marketId,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  const fee = (scope: string, scopeId: string, deliveryFeeMinor: string, extra = {}) =>
    http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope, scopeId, deliveryFeeMinor, fixture: true, ...extra });

  it('only pricing.manage holders configure pricing', async () => {
    const denied = await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(ops)
      .send({ scope: 'MARKET', scopeId: geo.marketId, deliveryFeeMinor: '50000' });
    expect(denied.status).toBe(403);
    await http().get(`/api/v1/admin/pricing/rules?marketId=${geo.marketId}`).set(ops).expect(403);
  });

  it('resolves the most specific scope, versions per scope, and falls back after retiring', async () => {
    const rules = app.get(PricingRulesService);
    expect((await fee('MARKET', geo.marketId, '50000')).status).toBe(201);
    expect((await fee('CITY', geo.cityId, '40000')).status).toBe(201);
    const storeV1 = await fee('STORE', shop.storeId, '30000').expect(201);
    expect(storeV1.body.data).toMatchObject({ version: 1, marketId: geo.marketId, fixture: true });
    const storeV2 = await fee('STORE', shop.storeId, '35000').expect(201);
    expect(storeV2.body.data.version).toBe(2);

    let applied = await rules.resolveDeliveryFee(context, 'YER', new Date());
    expect({ scope: applied.scope, version: applied.version, fee: applied.fee.minor }).toEqual({
      scope: 'STORE',
      version: 2,
      fee: 35000n,
    });

    for (const id of [storeV1.body.data.id, storeV2.body.data.id] as string[]) {
      await http()
        .post(`/api/v1/admin/pricing/delivery-fee-rules/${id}/retire`)
        .set(finance)
        .expect(200);
    }
    applied = await rules.resolveDeliveryFee(context, 'YER', new Date());
    expect({ scope: applied.scope, fee: applied.fee.minor }).toEqual({
      scope: 'CITY',
      fee: 40000n,
    });

    // A future version is not used yet.
    await fee('CITY', geo.cityId, '45000', {
      validFrom: new Date(Date.now() + 3600_000).toISOString(),
    }).expect(201);
    applied = await rules.resolveDeliveryFee(context, 'YER', new Date());
    expect(applied.fee.minor).toBe(40000n);
    applied = await rules.resolveDeliveryFee(context, 'YER', new Date(Date.now() + 7200_000));
    expect(applied.fee.minor).toBe(45000n);

    const listed = await http()
      .get(`/api/v1/admin/pricing/rules?marketId=${geo.marketId}`)
      .set(finance)
      .expect(200);
    expect(listed.body.data.length).toBeGreaterThanOrEqual(5);
  });

  it('commission rules: percentage or fixed, validated by the API and the database', async () => {
    const rules = app.get(PricingRulesService);
    const post = (body: Record<string, unknown>) =>
      http()
        .post('/api/v1/admin/pricing/commission-rules')
        .set(finance)
        .send({ scope: 'MERCHANT', scopeId: shop.merchantId, fixture: true, ...body });
    expect((await post({ strategy: 'PERCENTAGE' })).status).toBe(400);
    expect((await post({ strategy: 'PERCENTAGE', rateBps: 15000 })).status).toBe(400);
    expect((await post({ strategy: 'FIXED' })).status).toBe(400);
    expect((await post({ strategy: 'FIXED', fixedMinor: '5000', rateBps: 100 })).status).toBe(400);
    await post({ strategy: 'PERCENTAGE', rateBps: 1500 }).expect(201);
    const applied = await rules.resolveCommission(context, new Date());
    expect(applied).toMatchObject({ scope: 'MERCHANT', strategy: 'PERCENTAGE', rateBps: 1500 });

    await expect(
      prisma.$executeRaw`INSERT INTO commission_rules (id, market_id, scope, scope_id, version, strategy, rate_bps, fixed_minor)
        VALUES (${randomUUID()}::uuid, ${geo.marketId}::uuid, 'MARKET', ${geo.marketId}::uuid, 99, 'PERCENTAGE', 100, 5)`,
    ).rejects.toThrow(/commission_rules_strategy_check/);
  });

  it('rule values are immutable in the database; only retiring is allowed, once', async () => {
    const created = await fee('SERVICE_AREA', geo.areaId, '20000').expect(201);
    const id = created.body.data.id as string;
    await expect(
      prisma.$executeRaw`UPDATE pricing_rules SET delivery_fee_minor = 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM pricing_rules WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/immutable|permission denied/);
    await prisma.$executeRaw`UPDATE pricing_rules SET valid_until = now() + interval '1 day' WHERE id = ${id}::uuid`;
    await expect(
      prisma.$executeRaw`UPDATE pricing_rules SET valid_until = now() + interval '2 day' WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/immutable/);
  });

  it('refuses unknown scopes, past start dates and negative or oversized amounts', async () => {
    const unknown = await fee('CITY', randomUUID(), '1000');
    expect(unknown.status).toBe(404);
    expect(unknown.body.error.code).toBe('PRICING_SCOPE_NOT_FOUND');
    const past = await fee('MARKET', geo.marketId, '1000', {
      validFrom: new Date(Date.now() - 3600_000).toISOString(),
    });
    expect(past.status).toBe(400);
    expect((await fee('MARKET', geo.marketId, '-5')).status).toBe(400);
    expect((await fee('MARKET', geo.marketId, '1000000000000001')).status).toBe(400);
  });

  it('allocates versions without gaps or duplicates under concurrency', async () => {
    const other = await world.merchantWithStore(ops, geo);
    const results = await Promise.all(
      Array.from({ length: 6 }, (_, i) => fee('STORE', other.storeId, String(1000 + i))),
    );
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(201));
    expect(results.map((r) => r.body.data.version as number).sort()).toEqual([1, 2, 3, 4, 5, 6]);
  });

  it('production never creates or uses development fixtures', async () => {
    const env = app.get<AppEnv>(APP_ENV);
    const production = new PricingRulesService(
      prisma,
      app.get(AuditLogService),
      app.get(MarketQueries),
      app.get(CityQueries),
      app.get(ServiceAreaQueries),
      app.get(MerchantQueries),
      { ...env, NODE_ENV: 'production' },
    );
    const shop2 = await world.merchantWithStore(ops, geo);
    const ctx2: PricingContext = {
      ...context,
      storeId: shop2.storeId,
      merchantId: shop2.merchantId,
    };
    await fee('STORE', shop2.storeId, '99000').expect(201); // fixture
    // Dev and test use the fixture; production skips it and uses a real (non-fixture) rule.
    expect(
      (await app.get(PricingRulesService).resolveDeliveryFee(ctx2, 'YER', new Date())).fee.minor,
    ).toBe(99000n);
    await expect(production.resolveDeliveryFee(ctx2, 'YER', new Date())).rejects.toMatchObject({
      code: 'PRICING_NOT_CONFIGURED',
    });
    const actor = {
      principal: { userId: randomUUID() } as never,
      ctx: { requestId: 'test' } as never,
    };
    await expect(
      production.createDeliveryFeeRule(
        { scope: 'MARKET', scopeId: geo.marketId, deliveryFeeMinor: '1', fixture: true },
        actor,
      ),
    ).rejects.toMatchObject({ code: 'PRICING_FIXTURE_NOT_ALLOWED' });
  });
});
