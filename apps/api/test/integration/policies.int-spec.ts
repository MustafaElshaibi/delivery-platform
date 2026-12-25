import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PolicyResolver } from '../../src/modules/configuration/application/policy-resolver.js';
import { countrySubjectId } from '../../src/modules/configuration/domain/policy-registry.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const north = (metres: number) => ({ lat: CRATER.lat + (metres / 500) * 0.0045, lng: CRATER.lng });

/**
 * Business policies (DC-001, ADR-0012) through the real admin API and PostgreSQL: permissions,
 * validation, concurrency, inheritance, history, append-only storage, live effect, snapshots
 * (DC-004), the fail-closed courier cash limit and cash handovers (D-012).
 */
describe('Business policies (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let finance: Auth;
  let support: Auth;
  const http = () => world.http();
  const path = (key: string, scope: string, subjectId?: string) =>
    `/api/v1/admin/policies/${key}/scopes/${scope}${subjectId ? `?subjectId=${subjectId}` : ''}`;
  const view = async (auth: Auth, key: string, scope: string, subjectId?: string) =>
    (
      await http()
        .get(path(key, scope, subjectId))
        .set(auth)
        .expect(200)
    ).body.data;
  const put = (
    auth: Auth,
    key: string,
    scope: string,
    subjectId: string | undefined,
    value: object | null,
    expectedRevision: number,
    reason = 'Policy test change',
  ) =>
    http()
      .put(path(key, scope, subjectId))
      .set(auth)
      .send({ value, reason, expectedRevision });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');
  });

  afterAll(async () => {
    await app.close();
  });

  it('staff read the catalogue; only the owning permission changes a policy', async () => {
    const catalogue = await http().get('/api/v1/admin/policies').set(support).expect(200);
    const keys = catalogue.body.data.map((p: { key: string }) => p.key);
    expect(keys).toEqual(
      expect.arrayContaining(['dispatch.radii', 'courier.cash_limit', 'customer.cash_orders']),
    );
    const customer = await world.customer();
    await http().get('/api/v1/admin/policies').set(customer.auth).expect(403);

    const geo = await world.geography(ops);
    const radii = await view(support, 'dispatch.radii', 'MARKET', geo.marketId);
    expect(radii).toMatchObject({
      revision: 0,
      override: null,
      effective: { stepsMeters: [3000, 5000, 8000] },
      canEdit: false,
    });
    const value = { stepsMeters: [2000, 4000] };
    expect((await put(support, 'dispatch.radii', 'MARKET', geo.marketId, value, 0)).status).toBe(
      403,
    );
    expect((await put(finance, 'dispatch.radii', 'MARKET', geo.marketId, value, 0)).status).toBe(
      403,
    );
    const limit = { limit: { amountMinor: '5000000', currency: 'YER' } };
    expect((await put(ops, 'courier.cash_limit', 'MARKET', geo.marketId, limit, 0)).status).toBe(
      403,
    );
    const audited = () =>
      prisma.auditLog.count({
        where: {
          action: 'policy.changed',
          metadata: { path: ['subjectId'], equals: geo.marketId },
        },
      });
    const before = await audited(); // the market was configured for activation (cash limit)
    await put(ops, 'dispatch.radii', 'MARKET', geo.marketId, value, 0).expect(200);
    const current = await view(finance, 'courier.cash_limit', 'MARKET', geo.marketId);
    await put(
      finance,
      'courier.cash_limit',
      'MARKET',
      geo.marketId,
      limit,
      current.revision,
    ).expect(200);
    expect(
      await prisma.auditLog.count({
        where: {
          action: 'policy.changed',
          metadata: { path: ['subjectId'], equals: geo.marketId },
        },
      }),
    ).toBe(before + 2);
  });

  it('lists markets with their currency and minor-unit digits; other subjects have none', async () => {
    // YER has 2 minor-unit digits, BHD has 3.
    const create = async (currencyCode: string) => {
      const code = `t-${randomUUID().slice(0, 8)}`;
      const res = await http()
        .post('/api/v1/admin/geo/markets')
        .set(ops)
        .send({ code, name: code, currencyCode, countryCode: 'YE', cashRoundingMinor: '100' })
        .expect(201);
      return res.body.data.id as string;
    };
    const twoDigits = await create('YER');
    const threeDigits = await create('BHD');
    const subjects = async (scope: string) =>
      (await http().get(`/api/v1/admin/policies/subjects/${scope}`).set(finance).expect(200)).body
        .data as { id: string; currency: string | null; currencyExponent: number | null }[];

    const markets = await subjects('MARKET');
    expect(markets.find((m) => m.id === twoDigits)).toMatchObject({
      marketId: twoDigits,
      currency: 'YER',
      currencyExponent: 2,
    });
    expect(markets.find((m) => m.id === threeDigits)).toMatchObject({
      currency: 'BHD',
      currencyExponent: 3,
    });

    const countries = await subjects('COUNTRY');
    expect(countries.length).toBeGreaterThan(0);
    expect(countries.filter((c) => c.currency !== null || c.currencyExponent !== null)).toEqual([]);
  });

  it('rejects invalid values, wrong scopes, wrong currencies and unknown subjects', async () => {
    const geo = await world.geography(ops);
    const code = async (res: Promise<{ status: number; body: { error?: { code: string } } }>) => {
      const r = await res;
      return [r.status, r.body.error?.code];
    };
    expect(
      await code(
        put(ops, 'dispatch.radii', 'MARKET', geo.marketId, { stepsMeters: [5000, 3000] }, 0),
      ),
    ).toEqual([400, 'POLICY_VALUE_INVALID']);
    expect(
      await code(
        put(
          ops,
          'order.acceptance',
          'MARKET',
          geo.marketId,
          { timeoutMinutes: 5, reminderMinutes: 6 },
          0,
        ),
      ),
    ).toEqual([400, 'POLICY_VALUE_INVALID']);
    expect(
      await code(
        put(
          finance,
          'courier.cash_limit',
          'PLATFORM',
          undefined,
          {
            limit: { amountMinor: '1', currency: 'YER' },
          },
          0,
        ),
      ),
    ).toEqual([400, 'POLICY_SCOPE_NOT_ALLOWED']);
    expect(
      await code(
        put(
          finance,
          'courier.cash_limit',
          'MARKET',
          geo.marketId,
          {
            limit: { amountMinor: '100', currency: 'SAR' },
          },
          0,
        ),
      ),
    ).toEqual([400, 'POLICY_CURRENCY_MISMATCH']);
    expect(
      await code(put(ops, 'dispatch.radii', 'MARKET', randomUUID(), { stepsMeters: [3000] }, 0)),
    ).toEqual([404, 'POLICY_SUBJECT_NOT_FOUND']);
    expect((await http().get(path('nope.policy', 'PLATFORM')).set(ops)).status).toBe(404);
    expect(
      (await put(ops, 'dispatch.radii', 'MARKET', geo.marketId, { stepsMeters: [3000] }, 0, 'x'))
        .status,
    ).toBe(400); // reason too short
  });

  it('parallel edits with the same revision: one wins, the other gets 409', async () => {
    const geo = await world.geography(ops);
    const results = await Promise.all(
      [[2500], [3500], [4500]].map((steps) =>
        put(ops, 'dispatch.radii', 'CITY', geo.cityId, { stepsMeters: steps }, 0),
      ),
    );
    expect(results.map((r) => r.status).sort()).toEqual([200, 409, 409]);
    expect(results.filter((r) => r.status === 409)[0]!.body.error.code).toBe(
      'POLICY_REVISION_CONFLICT',
    );
    expect(
      await prisma.policyRevision.count({
        where: { key: 'dispatch.radii', subjectId: geo.cityId },
      }),
    ).toBe(1);
  });

  it('inherits along market → city → store; removing an override inherits again; history and rollback', async () => {
    const priced = await orders.pricedShop(ops);
    const { marketId, cityId } = priced.geo;
    const storeId = priced.shop.storeId;
    await put(
      ops,
      'order.acceptance',
      'MARKET',
      marketId,
      { timeoutMinutes: 10, reminderMinutes: 4 },
      0,
    ).expect(200);
    const atStore = await view(ops, 'order.acceptance', 'STORE', storeId);
    expect(atStore).toMatchObject({
      override: null,
      inherited: {
        value: { timeoutMinutes: 10, reminderMinutes: 4 },
        scope: 'MARKET',
        subjectId: marketId,
      },
      effective: { timeoutMinutes: 10, reminderMinutes: 4 },
      currency: 'YER',
    });
    await put(
      ops,
      'order.acceptance',
      'CITY',
      cityId,
      { timeoutMinutes: 12, reminderMinutes: 5 },
      0,
    ).expect(200);
    await put(
      ops,
      'order.acceptance',
      'STORE',
      storeId,
      { timeoutMinutes: 20, reminderMinutes: 6 },
      0,
    ).expect(200);
    const own = await view(ops, 'order.acceptance', 'STORE', storeId);
    expect(own).toMatchObject({
      revision: 1,
      override: { timeoutMinutes: 20, reminderMinutes: 6 },
      inherited: { scope: 'CITY', value: { timeoutMinutes: 12, reminderMinutes: 5 } },
      effective: { timeoutMinutes: 20, reminderMinutes: 6 },
    });

    // The order placed now snapshots 20 minutes; a later change never moves its deadline (DC-004).
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    const before = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    const minutes = (before.acceptanceDeadline!.getTime() - before.placedAt!.getTime()) / 60_000;
    expect(minutes).toBe(20);
    await put(ops, 'order.acceptance', 'STORE', storeId, null, 1).expect(200); // back to the city's
    const after = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    expect(after.acceptanceDeadline).toEqual(before.acceptanceDeadline);
    expect((await view(ops, 'order.acceptance', 'STORE', storeId)).effective).toEqual({
      timeoutMinutes: 12,
      reminderMinutes: 5,
    });

    const hist = await http()
      .get(`/api/v1/admin/policies/order.acceptance/scopes/STORE/history?subjectId=${storeId}`)
      .set(support)
      .expect(200);
    expect(
      hist.body.data.map((r: { revision: number; value: unknown; previousValue: unknown }) => [
        r.revision,
        r.value,
        r.previousValue,
      ]),
    ).toEqual([
      [2, null, { timeoutMinutes: 20, reminderMinutes: 6 }],
      [1, { timeoutMinutes: 20, reminderMinutes: 6 }, null],
    ]);
    // Rollback = a new revision carrying the old value.
    await put(
      ops,
      'order.acceptance',
      'STORE',
      storeId,
      hist.body.data[1].value,
      2,
      'Restore revision 1',
    ).expect(200);
    expect((await view(ops, 'order.acceptance', 'STORE', storeId)).effective).toEqual({
      timeoutMinutes: 20,
      reminderMinutes: 6,
    });

    // Revisions are append-only in the database itself (REVOKE for the runtime role + trigger).
    await expect(
      prisma.$executeRaw`UPDATE policy_revisions SET reason = 'tampered' WHERE subject_id = ${storeId}::uuid`,
    ).rejects.toThrow(/permission denied/); // runtime role: no UPDATE/DELETE (the trigger backs it up)
  });

  it('country, region, delivery area and merchant scopes: precedence, parents, keys and permissions (ADR-0028)', async () => {
    const geo = await world.geography(ops);
    const shop = await world.merchantWithStore(ops, geo);
    const store = await prisma.store.findUniqueOrThrow({ where: { id: shop.storeId } });
    // The harness market is in YE and its city already has a region.
    const country = 'YE';
    const city = await prisma.city.findUniqueOrThrow({ where: { id: store.cityId } });
    const regionId = city.regionId!;

    const resolver = app.get(PolicyResolver);
    // The caller names no region or country: the resolver finds both.
    const ctx = {
      marketId: geo.marketId,
      cityId: store.cityId,
      merchantId: store.merchantId,
      storeId: store.id,
    };
    const winner = async () => (await resolver.resolve('dispatch.radii', ctx)).source?.scope;
    const steps: [string, string][] = [
      ['COUNTRY', countrySubjectId(country)],
      ['MARKET', geo.marketId],
      ['REGION', regionId],
      ['CITY', store.cityId],
      ['MERCHANT', store.merchantId],
      ['STORE', store.id],
    ];
    let meters = 1000;
    for (const [scope, id] of steps) {
      const before = await view(ops, 'dispatch.radii', scope, id);
      const value = { stepsMeters: [(meters += 100)] };
      expect((await put(finance, 'dispatch.radii', scope, id, value, before.revision)).status).toBe(
        403,
      );
      await put(ops, 'dispatch.radii', scope, id, value, before.revision).expect(200);
      expect(await winner()).toBe(scope);
    }
    const national = countrySubjectId(country);
    const set = await view(ops, 'dispatch.radii', 'COUNTRY', national);
    await put(ops, 'dispatch.radii', 'COUNTRY', national, null, set.revision).expect(200);

    // A branch view inherits from the merchant, the next scope above it.
    expect((await view(ops, 'dispatch.radii', 'STORE', store.id)).inherited.scope).toBe('MERCHANT');

    // Delivery area: the destination's own rule beats the market's.
    const area = await prisma.serviceArea.findFirstOrThrow({ where: { cityId: store.cityId } });
    const rule = { minContactAttempts: 4, waitMinutes: 20 };
    await put(ops, 'delivery.unreachable', 'SERVICE_AREA', area.id, rule, 0).expect(200);
    expect(
      await resolver.require('delivery.unreachable', {
        marketId: geo.marketId,
        serviceAreaId: area.id,
      }),
    ).toEqual(rule);

    // Unknown subjects and scopes a policy does not declare are refused.
    for (const scope of ['COUNTRY', 'REGION', 'MERCHANT']) {
      await http()
        .get(path('dispatch.radii', scope, randomUUID()))
        .set(ops)
        .expect(404);
    }
    await http()
      .get(path('delivery.unreachable', 'SERVICE_AREA', randomUUID()))
      .set(ops)
      .expect(404);
    await http()
      .get(path('courier.cash_limit', 'MERCHANT', store.merchantId))
      .set(ops)
      .expect(400);

    // The database refuses a row whose subject does not match its scope's foreign key.
    const insert = (scope: string, column: string, subject: string, key: string) =>
      prisma.$executeRawUnsafe(
        `INSERT INTO policy_revisions (id, key, scope, subject_id, ${column}, revision, value, reason)
         VALUES (gen_random_uuid(), 'dispatch.radii', '${scope}', '${subject}', '${key}', 999, '{}', 'bad row')`,
      );
    await expect(insert('REGION', 'region_id', randomUUID(), regionId)).rejects.toThrow(
      /subject_check/,
    );
    await expect(insert('MERCHANT', 'region_id', regionId, regionId)).rejects.toThrow(
      /subject_check/,
    );
    await expect(insert('COUNTRY', 'country_code', countrySubjectId('SA'), 'YE')).rejects.toThrow(
      /subject_check/,
    );
    const missing = randomUUID();
    await expect(insert('MERCHANT', 'merchant_id', missing, missing)).rejects.toThrow(
      /merchant_id_fkey/,
    );
    await expect(insert('SERVICE_AREA', 'service_area_id', missing, missing)).rejects.toThrow(
      /service_area_id_fkey/,
    );
  });

  it('payment methods (D-018): Finance switches cash off for a market, for quotes and confirmation', async () => {
    const { geo, shop, productId } = await orders.pricedShop(ops);
    const off = { cashOnDelivery: false };
    expect((await put(ops, 'payment.methods', 'MARKET', geo.marketId, off, 0)).status).toBe(403);

    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId, quantity: 1 })
      .expect(201);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(c.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: geo.marketId,
      })
      .expect(201);
    const body = { addressId: address.body.data.id as string, paymentMethod: 'CASH' };
    const quote = () => http().post('/api/v1/checkout/quote').set(c.auth).send(body);
    const earlier = await quote().expect(201);

    await put(finance, 'payment.methods', 'MARKET', geo.marketId, off, 0).expect(200);
    // Neither the quote given before the change nor a new one can be used.
    const confirmed = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', orders.key())
      .send({ ...body, quoteId: earlier.body.data.quoteId });
    expect([confirmed.status, confirmed.body.error?.code]).toEqual([
      422,
      'PAYMENT_METHOD_UNAVAILABLE',
    ]);
    expect((await quote()).body.error?.code).toBe('PAYMENT_METHOD_UNAVAILABLE');
    const readiness = await http()
      .get(`/api/v1/admin/geo/markets/${geo.marketId}/readiness`)
      .set(ops)
      .expect(200);
    expect(JSON.stringify(readiness.body.data)).toContain('turn on cash on delivery');

    await put(finance, 'payment.methods', 'MARKET', geo.marketId, null, 1).expect(200);
    await quote().expect(201);
  });

  it('minimum order (D-011): the higher of the platform floor and the branch minimum applies', async () => {
    const { geo, shop, productId } = await orders.pricedShop(ops);
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId, quantity: 1 })
      .expect(201);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(c.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: geo.marketId,
      })
      .expect(201);
    const body = { addressId: address.body.data.id as string, paymentMethod: 'CASH' };
    const quote = () => http().post('/api/v1/checkout/quote').set(c.auth).send(body);
    const subtotal = BigInt((await quote().expect(201)).body.data.itemsSubtotalMinor);
    const { currencyCode: currency } = await prisma.market.findUniqueOrThrow({
      where: { id: geo.marketId },
    });
    const floor = (n: bigint) => ({ amount: { amountMinor: n.toString(), currency } });

    await put(finance, 'order.minimum', 'MARKET', geo.marketId, floor(subtotal + 1n), 0).expect(
      200,
    );
    expect((await quote()).body.error?.code).toBe('MINIMUM_ORDER_NOT_MET');
    // The listing and the store page show the same minimum as the quote.
    const shown = async () => {
      const near = await http()
        .get(`/api/v1/stores?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${geo.marketId}`)
        .expect(200);
      const page = await http().get(`/api/v1/stores/${shop.storeId}`).expect(200);
      const listed = (near.body.data as { id: string; minimumOrderMinor: string | null }[]).find(
        (s) => s.id === shop.storeId,
      );
      return [listed?.minimumOrderMinor, page.body.data.minimumOrderMinor];
    };
    expect(await shown()).toEqual([String(subtotal + 1n), String(subtotal + 1n)]);
    // The more specific scope replaces the market floor.
    await put(finance, 'order.minimum', 'CITY', geo.cityId, floor(subtotal), 0).expect(200);
    await quote().expect(201);
    // A branch may ask for more than the platform, never less.
    await prisma.store.update({
      where: { id: shop.storeId },
      data: { minimumOrderMinor: subtotal + 1n },
    });
    expect((await quote()).body.error?.code).toBe('MINIMUM_ORDER_NOT_MET');
    expect(await shown()).toEqual([String(subtotal + 1n), String(subtotal + 1n)]);
    await put(finance, 'order.minimum', 'CITY', geo.cityId, null, 1).expect(200);
    await put(finance, 'order.minimum', 'MARKET', geo.marketId, null, 1).expect(200);
  });

  it('dispatch reads the radii live; the order snapshot keeps its quote and deadline', async () => {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, {
      online: true,
      location: north(4000),
    });
    // This branch searches only within 2 km: the courier 4 km away is not offered.
    await put(
      ops,
      'dispatch.radii',
      'STORE',
      priced.shop.storeId,
      { stepsMeters: [2000] },
      0,
    ).expect(200);
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    expect(await prisma.deliveryOffer.count({ where: { deliveryId: d.id } })).toBe(0);
    // Widened by Operations: the next search step offers the courier, without a restart.
    await put(
      ops,
      'dispatch.radii',
      'STORE',
      priced.shop.storeId,
      { stepsMeters: [2000, 5000] },
      1,
    ).expect(200);
    await dispatch.offerNext(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({ where: { deliveryId: d.id } });
    expect(offer.courierId).toBe(courier.userId);
  });

  it('preparation-aware dispatch: lead time from policy, and a ready order starts the search at once', async () => {
    const priced = await orders.pricedShop(ops); // market lead time 15 min = preparation
    await put(
      ops,
      'dispatch.timing',
      'STORE',
      priced.shop.storeId,
      {
        leadTimeMinutes: 5,
        offerTtlSeconds: 45,
        locationMaxAgeSeconds: 120,
      },
      0,
    ).expect(200);
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    const accepted = (await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } }))
      .updatedAt;
    // 15 min preparation − 5 min lead time = search after about 10 minutes.
    const delay = (d.dispatchAt.getTime() - accepted.getTime()) / 60_000;
    expect(delay).toBeGreaterThan(9.9);
    expect(delay).toBeLessThan(10.1);
    expect(await dispatch.startDue(d.id)).toBe(false); // not due yet

    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    const ready = await prisma.delivery.findUniqueOrThrow({ where: { id: d.id } });
    expect(ready.dispatchAt.getTime()).toBeLessThanOrEqual(Date.now() + 1000);
    expect(
      await prisma.outboxMessage.count({
        where: { aggregateId: d.id, eventType: 'delivery.dispatch_due' },
      }),
    ).toBe(1);
    expect(await dispatch.startDue(d.id)).toBe(true);
  });

  it('cash limit (D-012): no limit means no cash deliveries; courier override; handovers lower the cash in hand', async () => {
    const priced = await orders.pricedShop(ops);
    const marketId = priced.geo.marketId;
    const courier = await world.courier(ops, priced.geo.cityId, {
      online: true,
      location: north(300),
    });

    // The order is taken while the market has a limit; then Finance removes the limit: the cash
    // delivery is not offered, cannot be assigned by hand, and new cash quotes are refused.
    const first = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, first.orderId, 'accept').expect(200);
    const market = await view(finance, 'courier.cash_limit', 'MARKET', marketId);
    await put(finance, 'courier.cash_limit', 'MARKET', marketId, null, market.revision).expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: first.orderId } });
    await dispatch.startDue(d.id);
    expect(await prisma.deliveryOffer.count({ where: { deliveryId: d.id } })).toBe(0);
    const manual = await http()
      .post(`/api/v1/admin/deliveries/${d.id}/assign`)
      .set(ops)
      .send({ courierId: courier.userId, reason: 'Testing the limit' });
    expect([manual.status, manual.body.error.code]).toEqual([422, 'CASH_LIMIT_NOT_CONFIGURED']);
    const buyer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(buyer.auth)
      .send({ storeId: priced.shop.storeId, productId: priced.productId, quantity: 1 })
      .expect(201);
    const home = await http()
      .post('/api/v1/me/addresses')
      .set(buyer.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market',
        location: CRATER,
        marketId: await world.storeMarket(priced.shop.storeId),
      })
      .expect(201);
    const refused = await http()
      .post('/api/v1/checkout/quote')
      .set(buyer.auth)
      .send({ addressId: home.body.data.id, paymentMethod: 'CASH' });
    expect([refused.status, refused.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    // Restore the market default for the rest of the test.
    await put(
      finance,
      'courier.cash_limit',
      'MARKET',
      marketId,
      market.override,
      market.revision + 1,
    ).expect(200);

    // A courier-specific limit applies (inherited market value is null; the override wins).
    await put(
      finance,
      'courier.cash_limit',
      'COURIER',
      courier.userId,
      {
        limit: { amountMinor: '200000', currency: 'YER' },
      },
      0,
    ).expect(200);
    const cash = await http()
      .get(`/api/v1/admin/couriers/${courier.userId}/cash`)
      .set(support)
      .expect(200);
    expect(cash.body.data).toMatchObject({
      limitMinor: '200000',
      limitSource: 'COURIER',
      heldMinor: '0',
    });
    await dispatch.offerNext(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    const step = (action: string, body: object = {}) =>
      http()
        .post(
          `/api/v1/courier/${action.startsWith('offers') ? '' : `deliveries/${d.id}/`}${action}`,
        )
        .set(courier.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body);
    await step(`offers/${offer.id}/accept`).expect(200);
    await orders.merchant(priced.shop.owner, first.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, first.orderId, 'ready').expect(200);
    for (const a of ['arrived', 'picked-up', 'departed']) await step(a).expect(200);
    await step('delivered', { collectedMinor: '170000' }).expect(200);
    // The Finance breakdown uses the same calculation (T-WEB-015): override, exposure and headroom.
    const breakdown = await http()
      .get(`/api/v1/admin/couriers/${courier.userId}/cash`)
      .set(support)
      .expect(200);
    expect(breakdown.body.data).toMatchObject({
      heldMinor: '170000',
      activeExpectedMinor: '0',
      exposureMinor: '170000',
      limitMinor: '200000',
      limitSource: 'COURIER',
      courierLimitMinor: '200000',
      remainingMinor: '30000',
    });
    expect(breakdown.body.data).toHaveProperty('marketLimitMinor');

    // 170,000 held: a second 170,000 delivery would pass the 200,000 limit, so it is not offered.
    const second = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, second.orderId, 'accept').expect(200);
    const d2 = await prisma.delivery.findFirstOrThrow({ where: { orderId: second.orderId } });
    await dispatch.startDue(d2.id);
    expect(await prisma.deliveryOffer.count({ where: { deliveryId: d2.id } })).toBe(0);

    // Finance records the handover (never more than held; Operations cannot record it).
    const { id: paymentId } = await prisma.payment.findFirstOrThrow({
      where: { orderId: first.orderId },
    });
    const handover = (auth: Auth, amountMinor: string) =>
      http()
        .post(`/api/v1/admin/couriers/${courier.userId}/cash/handovers`)
        .set(auth)
        .send({ paymentIds: [paymentId], amountMinor, note: 'Receipt 42' });
    expect((await handover(ops, '170000')).status).toBe(403);
    const tooMuch = await handover(finance, '170001');
    expect([tooMuch.status, tooMuch.body.error.code]).toEqual([422, 'HANDOVER_EXCEEDS_HELD_CASH']);
    const done = await handover(finance, '170000').expect(200);
    expect(done.body.data).toMatchObject({ heldMinor: '0', handedInMinor: '170000' });
    expect(
      await prisma.auditLog.count({
        where: { action: 'courier.cash_handed_in', resourceId: courier.userId },
      }),
    ).toBe(1);
    await expect(
      prisma.$executeRaw`DELETE FROM courier_cash_handovers WHERE courier_id = ${courier.userId}::uuid`,
    ).rejects.toThrow(/permission denied/); // runtime role: no UPDATE/DELETE (the trigger backs it up)

    // Exposure is back under the limit: the waiting delivery is offered on the next step.
    await dispatch.offerNext(d2.id);
    expect(
      (await prisma.deliveryOffer.findFirstOrThrow({ where: { deliveryId: d2.id } })).courierId,
    ).toBe(courier.userId);
  });

  it('customer cash-order limits come from the market policy (D-021)', async () => {
    const priced = await orders.pricedShop(ops);
    const c = await world.customer();
    const placeAs = async () => {
      await http()
        .post('/api/v1/cart/items')
        .set(c.auth)
        .send({ storeId: priced.shop.storeId, productId: priced.productId, quantity: 1 })
        .expect(201);
      const addressId = (
        await http()
          .post('/api/v1/me/addresses')
          .set(c.auth)
          .send({
            label: `Home ${randomUUID().slice(0, 4)}`,
            region: 'Aden',
            city: 'Aden',
            district: 'Crater',
            details: 'Crater, near the old market',
            location: CRATER,
            marketId: await world.storeMarket(priced.shop.storeId),
          })
          .expect(201)
      ).body.data.id as string;
      const quote = await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId, paymentMethod: 'CASH' })
        .expect(201);
      return http()
        .post('/api/v1/orders')
        .set(c.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ quoteId: quote.body.data.quoteId, addressId, paymentMethod: 'CASH' });
    };
    await placeAs().then((r) => expect(r.status).toBe(201));
    const blocked = await placeAs();
    expect([blocked.status, blocked.body.error.code]).toEqual([422, 'CASH_ORDER_LIMIT']);
    // Operations allows new customers 2 active cash orders in this market: effective at once.
    await put(
      ops,
      'customer.cash_orders',
      'MARKET',
      priced.geo.marketId,
      {
        newActiveOrders: 2,
        establishedActiveOrders: 3,
        establishedAfterCompletedOrders: 5,
        minAccountAgeDays: 0,
      },
      0,
    ).expect(200);
    await placeAs().then((r) => expect(r.status).toBe(201));
  });

  it('merchant invitations last 24 hours by default (D-022)', async () => {
    const geo = await world.geography(ops);
    const merchant = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `Policy Grill ${randomUUID().slice(0, 6)}`, marketId: geo.marketId })
      .expect(201);
    const invite = await http()
      .post(`/api/v1/admin/merchants/${merchant.body.data.id}/invitations`)
      .set(ops)
      .send({
        email: `owner-${randomUUID().slice(0, 8)}@example.test`,
        role: 'OWNER',
        allBranches: true,
      })
      .expect(201);
    const hours = (Date.parse(invite.body.data.expiresAt) - Date.now()) / 3_600_000;
    expect(hours).toBeGreaterThan(23.9);
    expect(hours).toBeLessThanOrEqual(24);
  });

  describe('scheduled changes (T-CONFIG-004)', () => {
    const KEY = 'courier.cash_remittance';
    const HOUR = 3_600_000;
    const hours = (dueAfterHours: number) => ({ dueAfterHours });
    const inMs = (ms: number) => new Date(Date.now() + ms).toISOString();
    const schedule = (
      auth: Auth,
      marketId: string,
      value: object | null,
      expectedRevision: number,
      effectiveFrom: string,
      key = KEY,
    ) =>
      http()
        .put(path(key, 'MARKET', marketId))
        .set(auth)
        .send({ value, reason: 'Scheduled test change', expectedRevision, effectiveFrom });
    const cancel = (auth: Auth, marketId: string, revision: number, expectedRevision: number) =>
      http()
        .post(
          `/api/v1/admin/policies/${KEY}/scopes/MARKET/scheduled/${revision}/cancel?subjectId=${marketId}`,
        )
        .set(auth)
        .send({ reason: 'No longer needed', expectedRevision });
    const dueAt = async (marketId: string, at?: Date) =>
      (await app.get(PolicyResolver).resolve(KEY, { marketId }, prisma, at)).value!.dueAfterHours;
    const statuses = async (marketId: string) =>
      (
        (
          await http()
            .get(`/api/v1/admin/policies/${KEY}/scopes/MARKET/history?subjectId=${marketId}`)
            .set(finance)
            .expect(200)
        ).body.data as { status: string }[]
      ).map((r) => r.status);

    it('applies exactly from its instant, replacing an immediate change made meanwhile', async () => {
      const { marketId } = await world.geography(ops);
      const from = inMs(HOUR);
      const res = await schedule(finance, marketId, hours(48), 0, from).expect(200);
      expect(res.body.data).toMatchObject({
        revision: 1,
        override: null,
        effective: hours(24),
        upcoming: [{ revision: 1, value: hours(48), effectiveFrom: from }],
      });
      await put(finance, KEY, 'MARKET', marketId, hours(36), 1).expect(200);
      const t = Date.parse(from);
      expect(await dueAt(marketId)).toBe(36);
      expect(await dueAt(marketId, new Date(t - 1))).toBe(36);
      expect(await dueAt(marketId, new Date(t))).toBe(48);
      expect(await dueAt(marketId, new Date(t + 1))).toBe(48);
      expect(await statuses(marketId)).toEqual(['CURRENT', 'SCHEDULED']);
    });

    it('takes effect by the server clock with no job, and then cannot be cancelled', async () => {
      const { marketId } = await world.geography(ops);
      await schedule(finance, marketId, hours(72), 0, inMs(4000)).expect(200);
      expect(await dueAt(marketId)).toBe(24);
      await new Promise((r) => setTimeout(r, 4700));
      expect(await dueAt(marketId)).toBe(72);
      expect(await view(finance, KEY, 'MARKET', marketId)).toMatchObject({
        override: hours(72),
        effective: hours(72),
        upcoming: [],
      });
      const late = await cancel(finance, marketId, 1, 1);
      expect([late.status, late.body.error.code]).toEqual([
        409,
        'POLICY_SCHEDULE_ALREADY_EFFECTIVE',
      ]);
      // A change made after it took effect wins over it.
      await put(finance, KEY, 'MARKET', marketId, hours(12), 1).expect(200);
      expect(await dueAt(marketId)).toBe(12);
    });

    it('cancels a pending change with a new revision, audited', async () => {
      const { marketId } = await world.geography(ops);
      const from = inMs(HOUR);
      await schedule(finance, marketId, hours(48), 0, from).expect(200);
      const code = async (res: ReturnType<typeof cancel>) => (await res).body.error?.code;
      expect(await code(cancel(finance, marketId, 1, 0))).toBe('POLICY_REVISION_CONFLICT');
      expect(await code(cancel(finance, marketId, 9, 1))).toBe('POLICY_SCHEDULE_NOT_FOUND');
      expect((await cancel(ops, marketId, 1, 1)).status).toBe(403);
      const done = await cancel(finance, marketId, 1, 1).expect(200);
      expect(done.body.data).toMatchObject({ revision: 2, upcoming: [] });
      expect(await dueAt(marketId, new Date(Date.parse(from) + 1))).toBe(24);
      expect(await code(cancel(finance, marketId, 1, 2))).toBe('POLICY_SCHEDULE_ALREADY_CANCELLED');
      expect(await statuses(marketId)).toEqual(['CANCELLATION', 'CANCELLED']);
      for (const action of ['policy.scheduled', 'policy.schedule_cancelled']) {
        expect(
          await prisma.auditLog.count({
            where: { action, metadata: { path: ['subjectId'], equals: marketId } },
          }),
        ).toBe(1);
      }
    });

    it('schedules the end of an override', async () => {
      const { marketId } = await world.geography(ops);
      await put(finance, KEY, 'MARKET', marketId, hours(36), 0).expect(200);
      const from = inMs(HOUR);
      await schedule(finance, marketId, null, 1, from).expect(200);
      expect(await dueAt(marketId)).toBe(36);
      expect(await dueAt(marketId, new Date(from))).toBe(24);
    });

    it('is refused for non-schedulable policies, past or zone-less times and other roles', async () => {
      const { marketId } = await world.geography(ops);
      const outcome = async (res: ReturnType<typeof schedule>) => {
        const r = await res;
        return [r.status, r.body.error?.code];
      };
      const radii = { stepsMeters: [3000] };
      expect(
        await outcome(schedule(ops, marketId, radii, 0, inMs(HOUR), 'dispatch.radii')),
      ).toEqual([400, 'POLICY_NOT_SCHEDULABLE']);
      expect(await outcome(schedule(finance, marketId, hours(48), 0, inMs(-1000)))).toEqual([
        400,
        'POLICY_EFFECTIVE_DATE_INVALID',
      ]);
      expect((await schedule(finance, marketId, hours(48), 0, '2099-01-01T00:00:00')).status).toBe(
        400,
      );
      expect((await schedule(ops, marketId, hours(48), 0, inMs(HOUR))).status).toBe(403);
      const catalogue = await http().get('/api/v1/admin/policies').set(support).expect(200);
      expect(
        (catalogue.body.data as { key: string; schedulable: boolean }[])
          .filter((p) => p.schedulable)
          .map((p) => p.key)
          .sort(),
      ).toEqual([
        'courier.cash_limit',
        'courier.cash_remittance',
        'courier.own_change',
        'merchant.debt_limit',
        'order.minimum',
        'payment.methods',
        'payments.online_collection',
        'settlement.courier_schedule',
        'settlement.merchant_schedule',
        'settlement.payouts',
      ]);
    });

    it('needs recent authentication to schedule and to cancel (T-AUTH-020)', async () => {
      const { marketId } = await world.geography(ops);
      const stale = await world.staff('FINANCE');
      await schedule(stale, marketId, hours(48), 0, inMs(HOUR)).expect(200);
      const payload = stale.Authorization.split('.')[1]!;
      const { sub } = JSON.parse(Buffer.from(payload, 'base64url').toString()) as { sub: string };
      await prisma.userSession.updateMany({
        where: { userId: sub },
        data: { recentAuthAt: new Date(Date.now() - 24 * HOUR) },
      });
      for (const res of [
        await schedule(stale, marketId, hours(72), 1, inMs(HOUR)),
        await cancel(stale, marketId, 1, 1),
      ]) {
        expect([res.status, res.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
      }
    });

    it('concurrent scheduling and cancelling: one wins, the others get 409', async () => {
      const { marketId } = await world.geography(ops);
      const scheduled = await Promise.all(
        [30, 40, 50].map((h) => schedule(finance, marketId, hours(h), 0, inMs(HOUR))),
      );
      expect(scheduled.map((r) => r.status).sort()).toEqual([200, 409, 409]);
      const cancelled = await Promise.all([
        cancel(finance, marketId, 1, 1),
        cancel(finance, marketId, 1, 1),
      ]);
      expect(cancelled.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await prisma.policyRevision.count({ where: { key: KEY, subjectId: marketId } })).toBe(
        2,
      );
    });

    it('the database refuses backdating and cancelling what already applies', async () => {
      const { marketId } = await world.geography(ops);
      await put(finance, KEY, 'MARKET', marketId, hours(36), 0).expect(200);
      const row = {
        key: KEY,
        scope: 'MARKET' as const,
        subjectId: marketId,
        marketId,
        revision: 2,
        reason: 'direct insert',
      };
      await expect(
        prisma.policyRevision.create({
          data: { ...row, value: hours(48), effectiveFrom: new Date(Date.now() - HOUR) },
        }),
      ).rejects.toThrow(/effective_from_check/);
      await expect(
        prisma.policyRevision.create({ data: { ...row, cancelsRevision: 1 } }),
      ).rejects.toThrow(/cancel_pending_only/);
    });
  });
});
