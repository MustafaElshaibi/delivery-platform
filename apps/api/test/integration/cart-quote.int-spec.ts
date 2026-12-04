import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { QuoteService } from '../../src/modules/pricing/pricing.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE } from '../helpers/marketplace.js';

/**
 * T-CART-001 and T-PRICING-002: one-store cart, server-computed cash quotes with every component,
 * rule versions and the market, and the re-check that order creation will rely on (D-016).
 */
describe('Cart and quotes (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let other: { merchantId: string; storeId: string; owner: Auth };
  let ids: { kofta: string; salad: string; otherTea: string };
  const http = () => world.http();

  const product = async (owner: Auth, storeId: string, name: string, priceMinor: string) => {
    const cat = await http()
      .post(`/api/v1/merchant/stores/${storeId}/categories`)
      .set(owner)
      .send({ name: `C ${name} ${randomUUID().slice(0, 6)}` })
      .expect(201);
    const p = await http()
      .post(`/api/v1/merchant/stores/${storeId}/products`)
      .set(owner)
      .send({ categoryId: cat.body.data.id, name, priceMinor })
      .expect(201);
    return p.body.data.id as string;
  };

  /** Fixture rules (development only) for a market: fee 650.00, commission 15%. */
  const rulesFor = async (marketId: string) => {
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope: 'MARKET', scopeId: marketId, deliveryFeeMinor: '65000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1500,
        fixture: true,
      })
      .expect(201);
  };

  const address = async (
    auth: Auth,
    location = CRATER,
    marketId = location === CRATER ? geo.marketId : undefined,
  ) =>
    (
      await http()
        .post('/api/v1/me/addresses')
        .set(auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location,
          marketId,
        })
        .expect(201)
    ).body.data.id as string;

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
    await rulesFor(geo.marketId);
    await world.marketCashLimit(finance, geo.marketId);
    shop = await world.merchantWithStore(ops, geo);
    other = await world.merchantWithStore(ops, geo);
    ids = {
      kofta: await product(shop.owner, shop.storeId, 'Kofta', '120000'),
      salad: await product(shop.owner, shop.storeId, 'Salad', '62475'),
      otherTea: await product(other.owner, other.storeId, 'Tea', '30000'),
    };
  });

  afterAll(async () => {
    await app.close();
  });

  it('keeps one store per cart; merges identical selections; only customers have carts', async () => {
    const c = await world.customer();
    const add = (body: Record<string, unknown>) =>
      http().post('/api/v1/cart/items').set(c.auth).send(body);
    await add({ storeId: shop.storeId, productId: ids.kofta, quantity: 1 }).expect(201);
    const merged = await add({ storeId: shop.storeId, productId: ids.kofta, quantity: 2 }).expect(
      201,
    );
    expect(merged.body.data.items).toHaveLength(1);
    expect(merged.body.data.items[0]).toMatchObject({
      quantity: 3,
      productName: 'Kofta',
      unitPriceMinor: '120000',
      available: true,
    });

    const mismatch = await add({ storeId: other.storeId, productId: ids.otherTea, quantity: 1 });
    expect(mismatch.status).toBe(409);
    expect(mismatch.body.error.code).toBe('CART_STORE_MISMATCH');
    const replaced = await add({
      storeId: other.storeId,
      productId: ids.otherTea,
      quantity: 1,
      replaceCart: true,
    }).expect(201);
    expect(replaced.body.data).toMatchObject({ storeId: other.storeId });
    expect(replaced.body.data.items).toHaveLength(1);

    const wrongStore = await add({
      storeId: shop.storeId,
      productId: ids.otherTea,
      quantity: 1,
      replaceCart: true,
    });
    expect(wrongStore.status).toBe(422);
    expect(wrongStore.body.error.code).toBe('ITEM_UNAVAILABLE');
    expect(
      (await add({ storeId: other.storeId, productId: ids.otherTea, quantity: 1001 })).status,
    ).toBe(400);

    const itemId = replaced.body.data.items[0].id as string;
    const intruder = await world.customer();
    await http()
      .patch(`/api/v1/cart/items/${itemId}`)
      .set(intruder.auth)
      .send({ quantity: 5 })
      .expect(404);
    await http()
      .patch(`/api/v1/cart/items/${itemId}`)
      .set(c.auth)
      .send({ quantity: 5 })
      .expect(200);
    const emptied = await http().delete(`/api/v1/cart/items/${itemId}`).set(c.auth).expect(200);
    expect(emptied.body.data.items).toEqual([]);

    await http().get('/api/v1/cart').expect(401);
    await http().get('/api/v1/cart').set(shop.owner).expect(403);
  });

  it('quotes a cash order with every component, rule versions and market (D-003a example)', async () => {
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.kofta, quantity: 1 })
      .expect(201);
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.salad, quantity: 2 })
      .expect(201);
    const addressId = await address(c.auth);
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    expect(quote.body.data).toMatchObject({
      storeId: shop.storeId,
      currency: 'YER',
      itemsSubtotalMinor: '244950',
      deliveryFeeMinor: '65000',
      discountMinor: '0',
      serviceFeeMinor: '0',
      taxMinor: '0',
      exactPayableMinor: '309950',
      cashRoundingMinor: '50',
      payableMinor: '310000',
    });
    expect(quote.body.data.lines.map((l: { lineTotalMinor: string }) => l.lineTotalMinor)).toEqual([
      '120000',
      '124950',
    ]);
    expect(quote.body.data).not.toHaveProperty('commissionMinor'); // not shown to customers
    const expires = Date.parse(quote.body.data.expiresAt) - Date.now();
    expect(expires).toBeGreaterThan(4 * 60_000);
    expect(expires).toBeLessThanOrEqual(5 * 60_000 + 5_000);

    const row = await prisma.priceQuote.findUniqueOrThrow({
      where: { id: quote.body.data.quoteId },
    });
    expect(row).toMatchObject({
      customerId: c.userId,
      marketId: geo.marketId,
      serviceAreaId: geo.areaId,
      commissionMinor: 36743n,
      commissionStrategy: 'PERCENTAGE',
      commissionRateBps: 1500,
      deliveryFeeRuleVersion: 2, // v1 is the default the market was activated with
    });
    await expect(
      prisma.$executeRaw`UPDATE price_quotes SET payable_minor = 1 WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/immutable|permission denied/);
  });

  it('refuses quotes that cannot be honoured, with a reason the customer understands', async () => {
    const c = await world.customer();
    const quote = (body: Record<string, unknown>) =>
      http().post('/api/v1/checkout/quote').set(c.auth).send(body);
    const addressId = await address(c.auth);
    const empty = await quote({ addressId, paymentMethod: 'CASH' });
    expect([empty.status, empty.body.error.code]).toEqual([422, 'CART_EMPTY']);

    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.salad, quantity: 1 })
      .expect(201);
    const online = await quote({ addressId, paymentMethod: 'ONLINE' });
    expect(online.body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    const far = await quote({ addressId: await address(c.auth, OUTSIDE), paymentMethod: 'CASH' });
    expect(far.body.error.code).toBe('OUTSIDE_SERVICE_AREA');
    const notMine = await quote({
      addressId: await address((await world.customer()).auth),
      paymentMethod: 'CASH',
    });
    expect([notMine.status, notMine.body.error.code]).toEqual([404, 'ADDRESS_NOT_FOUND']);

    await http()
      .put(`/api/v1/merchant/stores/${shop.storeId}/busy`)
      .set(shop.owner)
      .send({ minutes: 15 })
      .expect(200);
    expect((await quote({ addressId, paymentMethod: 'CASH' })).body.error.code).toBe('STORE_BUSY');
    await http()
      .put(`/api/v1/merchant/stores/${shop.storeId}/busy`)
      .set(shop.owner)
      .send({ minutes: null })
      .expect(200);

    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}`)
      .set(shop.owner)
      .send({ minimumOrderMinor: '100000' })
      .expect(200);
    expect((await quote({ addressId, paymentMethod: 'CASH' })).body.error.code).toBe(
      'MINIMUM_ORDER_NOT_MET',
    );
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}`)
      .set(shop.owner)
      .send({ minimumOrderMinor: null })
      .expect(200);
    await quote({ addressId, paymentMethod: 'CASH' }).expect(201);
  });

  it('needs a cash limit, pricing rules and stock; never invents a fee or quantity', async () => {
    // An active market whose limit and rules were removed after activation (activation itself
    // requires them, D-004): quotes must refuse rather than invent values.
    const bare = await world.geography(ops);
    const limitPath = `/api/v1/admin/policies/courier.cash_limit/scopes/MARKET?subjectId=${bare.marketId}`;
    const limit = await http().get(limitPath).set(finance).expect(200);
    await http()
      .put(limitPath)
      .set(finance)
      .send({
        value: null,
        reason: 'Test: remove the limit',
        expectedRevision: limit.body.data.revision,
      })
      .expect(200);
    const rules = await http()
      .get(`/api/v1/admin/pricing/rules?marketId=${bare.marketId}`)
      .set(finance)
      .expect(200);
    for (const r of rules.body.data as { id: string; kind: string }[]) {
      const kind = r.kind === 'DELIVERY_FEE' ? 'delivery-fee-rules' : 'commission-rules';
      await http().post(`/api/v1/admin/pricing/${kind}/${r.id}/retire`).set(finance).expect(200);
    }
    const store = await world.merchantWithStore(ops, bare, { kind: 'GROCERY' });
    const rice = await product(store.owner, store.storeId, 'Rice 5 kg', '450000');
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: store.storeId, productId: rice, quantity: 2 })
      .expect(201);
    const addressId = await address(c.auth, CRATER, bare.marketId);
    const quote = () =>
      http().post('/api/v1/checkout/quote').set(c.auth).send({ addressId, paymentMethod: 'CASH' });
    // D-012: no courier cash limit in this market, so no cash orders at all.
    expect((await quote()).body.error.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    await world.marketCashLimit(finance, bare.marketId);
    expect((await quote()).body.error.code).toBe('INSUFFICIENT_STOCK'); // tracked, 0 on hand
    const stock = await http()
      .get(`/api/v1/merchant/stores/${store.storeId}/inventory`)
      .set(store.owner)
      .expect(200);
    await http()
      .post(
        `/api/v1/merchant/stores/${store.storeId}/inventory/${stock.body.data[0].itemId}/adjust`,
      )
      .set(store.owner)
      .send({ onHand: 5, reason: 'Delivery received' })
      .expect(201);
    expect((await quote()).body.error.code).toBe('PRICING_NOT_CONFIGURED');
    await rulesFor(bare.marketId);
    await quote().expect(201);
  });

  it('confirming a quote re-prices it: changes and expiry give QUOTE_CHANGED (D-016)', async () => {
    const quotes = app.get(QuoteService);
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId: ids.kofta, quantity: 1 })
      .expect(201);
    const addressId = await address(c.auth);
    const created = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    const quoteId = created.body.data.quoteId as string;
    const request = {
      customerId: c.userId,
      storeId: shop.storeId,
      address: { addressId, location: CRATER, marketId: geo.marketId },
      paymentMethod: 'CASH' as const,
      lines: [{ productId: ids.kofta, quantity: 1 }],
    };
    const ok = await prisma.$transaction((tx) => quotes.confirm(tx, quoteId, request));
    expect(ok.priced.components.payable.minor).toBe(185000n);

    const otherCustomer = { ...request, customerId: randomUUID() };
    await expect(
      prisma.$transaction((tx) => quotes.confirm(tx, quoteId, otherCustomer)),
    ).rejects.toMatchObject({ code: 'QUOTE_NOT_FOUND' });
    await expect(
      prisma.$transaction((tx) =>
        quotes.confirm(tx, quoteId, { ...request, lines: [{ productId: ids.kofta, quantity: 2 }] }),
      ),
    ).rejects.toMatchObject({ code: 'QUOTE_CHANGED' });

    // An expired copy of the same quote.
    const expiredId = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO price_quotes
      SELECT ${expiredId}::uuid, customer_id, store_id, market_id, currency, address_id, service_area_id,
             payment_method, cart_hash, lines, items_subtotal_minor, merchant_discount_minor,
             platform_discount_minor, commission_base_minor, commission_minor, delivery_fee_minor,
             service_fee_minor, tax_minor, exact_payable_minor, cash_rounding_minor, payable_minor,
             delivery_fee_rule_id, delivery_fee_rule_version, commission_rule_id,
             commission_rule_version, commission_strategy, commission_rate_bps, commission_fixed_minor,
             now() - interval '1 minute', now() - interval '10 minutes'
        FROM price_quotes WHERE id = ${quoteId}::uuid`;
    await expect(
      prisma.$transaction((tx) => quotes.confirm(tx, expiredId, request)),
    ).rejects.toMatchObject({
      code: 'QUOTE_CHANGED',
      details: [{ field: 'quoteId', issue: 'expired' }],
    });

    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${ids.kofta}`)
      .set(shop.owner)
      .send({ priceMinor: '125000' })
      .expect(200);
    await expect(
      prisma.$transaction((tx) => quotes.confirm(tx, quoteId, request)),
    ).rejects.toMatchObject({
      code: 'QUOTE_CHANGED',
      details: [{ field: 'quoteId', issue: 'changed' }],
    });
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${ids.kofta}`)
      .set(shop.owner)
      .send({ priceMinor: '120000' })
      .expect(200);
  });
});
