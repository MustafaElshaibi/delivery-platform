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
import { StoreTypeQueries } from '../../src/modules/merchants/application/store-types.queries.js';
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
      storeKind: 'RESTAURANT',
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
      app.get(StoreTypeQueries),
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

  it('ranks the category rate under local rules and runs promotions at their own level', async () => {
    const rules = app.get(PricingRulesService);
    const g = await world.geography(ops);
    const s = await world.merchantWithStore(ops, g);
    const ctx: PricingContext = {
      storeId: s.storeId,
      merchantId: s.merchantId,
      serviceAreaId: g.areaId,
      cityId: g.cityId,
      marketId: g.marketId,
      storeKind: 'RESTAURANT',
    };
    const commission = (scope: string, scopeId: string, rateBps: number, extra = {}) =>
      http()
        .post('/api/v1/admin/pricing/commission-rules')
        .set(finance)
        .send({ scope, scopeId, strategy: 'PERCENTAGE', rateBps, fixture: true, ...extra });
    const applied = async (at = new Date(), c = ctx) => {
      const r = await rules.resolveCommission(c, at);
      return [r.scope, r.rateBps];
    };
    const soon = new Date(Date.now() + 3_600_000).toISOString();

    await commission('MARKET', g.marketId, 1500).expect(201);
    await commission('CATEGORY', g.marketId, 1000, { storeKind: 'RESTAURANT' }).expect(201);
    const grocery = await commission('CATEGORY', g.marketId, 500, { storeKind: 'GROCERY' });
    expect(grocery.body.data).toMatchObject({ version: 1, storeKind: 'GROCERY' });
    expect(await applied()).toEqual(['CATEGORY', 1000]);
    expect(await applied(new Date(), { ...ctx, storeKind: 'GROCERY' })).toEqual(['CATEGORY', 500]);

    // Invalid shapes.
    await commission('CATEGORY', g.marketId, 900).expect(400);
    await commission('MARKET', g.marketId, 900, { storeKind: 'GROCERY' }).expect(400);
    await commission('MARKET', g.marketId, 900, { promotional: true }).expect(400);
    await commission('MARKET', g.marketId, 900, { validUntil: soon }).expect(400);
    await commission('MARKET', g.marketId, 900, {
      promotional: true,
      validUntil: new Date(Date.now() - 1000).toISOString(),
    }).expect(400);
    await fee('CATEGORY', g.marketId, '1000').expect(400);

    // A category promotion beats the standard category rate, even a newer one, then expires.
    const promo = await commission('CATEGORY', g.marketId, 200, {
      storeKind: 'RESTAURANT',
      promotional: true,
      validUntil: soon,
    }).expect(201);
    await commission('CATEGORY', g.marketId, 1100, { storeKind: 'RESTAURANT' }).expect(201);
    expect(await applied()).toEqual(['CATEGORY', 200]);
    expect(await applied(new Date(Date.now() + 7_200_000))).toEqual(['CATEGORY', 1100]);

    // A city rate ranks above the category; a merchant's own rate is untouched by promotions.
    const city = await commission('CITY', g.cityId, 1200).expect(201);
    expect(await applied()).toEqual(['CITY', 1200]);
    await http()
      .post(`/api/v1/admin/pricing/commission-rules/${city.body.data.id}/retire`)
      .set(finance)
      .expect(200);
    await commission('MERCHANT', s.merchantId, 800).expect(201);
    expect(await applied()).toEqual(['MERCHANT', 800]);

    const view = await http()
      .get(`/api/v1/admin/pricing/commission-effective?storeId=${s.storeId}`)
      .set(finance)
      .expect(200);
    expect(view.body.data.effective).toMatchObject({ scope: 'MERCHANT', rateBps: 800 });
    const category = view.body.data.levels.find((l: { scope: string }) => l.scope === 'CATEGORY');
    expect(category.applies).toBe(false);
    expect(category.rules.map((r: { state: string }) => r.state)).toEqual([
      'SHADOWED',
      'CURRENT',
      'SHADOWED',
    ]);
    await http()
      .get(`/api/v1/admin/pricing/commission-effective?storeId=${s.storeId}`)
      .set(ops)
      .expect(403);

    // Ending a promotion early; the database refuses to extend one.
    await expect(
      prisma.commissionRule.update({
        where: { id: promo.body.data.id },
        data: { validUntil: new Date(Date.now() + 86_400_000) },
      }),
    ).rejects.toThrow(/immutable/);
    const ended = await http()
      .post(`/api/v1/admin/pricing/commission-rules/${promo.body.data.id}/retire`)
      .set(finance)
      .expect(200);
    expect(new Date(ended.body.data.validUntil).getTime()).toBeLessThan(new Date(soon).getTime());
  });

  it('the database guards category and promotion rows, and versions per category', async () => {
    const g = await world.geography(ops);
    const insert = (scope: string, scopeId: string, kind: string | null, promo: boolean, v = 1) =>
      prisma.$executeRaw`INSERT INTO commission_rules
        (id, market_id, scope, scope_id, store_kind, version, strategy, rate_bps, promotional)
        VALUES (gen_random_uuid(), ${g.marketId}::uuid, ${scope}::"PricingScope", ${scopeId}::uuid,
                ${kind}::"StoreKind", ${v}, 'PERCENTAGE', 100, ${promo})`;
    await expect(insert('CATEGORY', g.marketId, null, false)).rejects.toThrow(/category_check/);
    await expect(insert('MARKET', g.marketId, 'GROCERY', false)).rejects.toThrow(/category_check/);
    await expect(insert('CATEGORY', g.cityId, 'GROCERY', false)).rejects.toThrow(/category_check/);
    await expect(insert('MARKET', g.marketId, null, true)).rejects.toThrow(/promotion_check/);
    await expect(
      prisma.$executeRaw`INSERT INTO pricing_rules (id, market_id, scope, scope_id, version, delivery_fee_minor)
        VALUES (gen_random_uuid(), ${g.marketId}::uuid, 'CATEGORY', ${g.marketId}::uuid, 1, 1)`,
    ).rejects.toThrow(/no_category_check/);
    // NULLS NOT DISTINCT: a repeated version is refused with and without a category.
    await insert('MARKET', g.marketId, null, false, 50);
    await expect(insert('MARKET', g.marketId, null, false, 50)).rejects.toThrow(/23505|[Uu]nique/);
    await insert('CATEGORY', g.marketId, 'GROCERY', false);
    await expect(insert('CATEGORY', g.marketId, 'GROCERY', false)).rejects.toThrow(
      /23505|[Uu]nique/,
    );

    const create = () =>
      http().post('/api/v1/admin/pricing/commission-rules').set(finance).send({
        scope: 'CATEGORY',
        scopeId: g.marketId,
        storeKind: 'RESTAURANT',
        strategy: 'PERCENTAGE',
        rateBps: 100,
        fixture: true,
      });
    const both = await Promise.all([create(), create()]);
    expect(both.map((r) => r.body.data.version as number).sort()).toEqual([1, 2]);
  });

  it('a promotion alone is not a market default commission', async () => {
    const g = await world.geography(ops);
    const rules = app.get(PricingRulesService);
    // The helper market may already have defaults: end them first.
    await prisma.$executeRaw`UPDATE commission_rules SET valid_until = clock_timestamp()
      WHERE market_id = ${g.marketId}::uuid AND valid_until IS NULL`;
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: g.marketId,
        strategy: 'PERCENTAGE',
        rateBps: 100,
        fixture: true,
        promotional: true,
        validUntil: new Date(Date.now() + 3_600_000).toISOString(),
      })
      .expect(201);
    expect((await rules.marketDefaults(g.marketId)).commission).toBe(false);
  });

  it('prices zone pairs below branch and merchant fees, one direction only', async () => {
    const rules = app.get(PricingRulesService);
    const g = await world.geography(ops);
    const s = await world.merchantWithStore(ops, g);
    // A second zone id of the same city stands in for the branch's zone.
    const [other] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO service_areas (city_id, name, boundary, status)
      SELECT city_id, name || ' origin', boundary, 'INACTIVE'::"GeoStatus"
        FROM service_areas WHERE id = ${g.areaId}::uuid RETURNING id`;
    const originAreaId = other!.id;
    const ctx: PricingContext = {
      storeId: s.storeId,
      merchantId: s.merchantId,
      serviceAreaId: g.areaId,
      cityId: g.cityId,
      marketId: g.marketId,
      storeKind: 'RESTAURANT',
      originAreaId,
    };
    const applied = async (c = ctx) => {
      const r = await rules.resolveDeliveryFee(c, 'YER', new Date());
      return [r.scope, r.fee.minor];
    };
    await fee('MARKET', g.marketId, '100').expect(201);
    await fee('SERVICE_AREA', g.areaId, '200').expect(201);
    const pair = await fee('ZONE_PAIR', g.areaId, '300', { originAreaId }).expect(201);
    expect(pair.body.data).toMatchObject({ version: 1, originAreaId, marketId: g.marketId });
    expect(await applied()).toEqual(['ZONE_PAIR', 300n]);
    // Another origin, an unknown origin and the reverse direction do not match.
    expect(await applied({ ...ctx, originAreaId: g.areaId })).toEqual(['SERVICE_AREA', 200n]);
    expect(await applied({ ...ctx, originAreaId: null })).toEqual(['SERVICE_AREA', 200n]);
    await fee('MERCHANT', s.merchantId, '400').expect(201);
    expect(await applied()).toEqual(['MERCHANT', 400n]);

    await fee('ZONE_PAIR', g.areaId, '1').expect(400);
    await fee('MARKET', g.marketId, '1', { originAreaId }).expect(400);
    await fee('ZONE_PAIR', g.areaId, '1', { originAreaId: geo.areaId }).expect(400);
    await expect(
      prisma.$executeRaw`INSERT INTO pricing_rules (id, market_id, scope, scope_id, version, delivery_fee_minor)
        VALUES (gen_random_uuid(), ${g.marketId}::uuid, 'ZONE_PAIR', ${g.areaId}::uuid, 9, 1)`,
    ).rejects.toThrow(/zone_pair_check/);
    await expect(
      prisma.$executeRaw`INSERT INTO commission_rules (id, market_id, scope, scope_id, version, strategy, rate_bps)
        VALUES (gen_random_uuid(), ${g.marketId}::uuid, 'ZONE_PAIR', ${g.areaId}::uuid, 9, 'PERCENTAGE', 1)`,
    ).rejects.toThrow(/no_zone_pair_check/);
  });
});
