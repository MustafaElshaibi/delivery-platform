import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { tripDistance } from '../../src/modules/delivery/application/payout-resolver.js';
import { payoutAmount } from '../../src/modules/delivery/domain/payout-rules.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-010 (D-011): courier pay by zone, city or market, shown on the offer, fixed on the
 * assignment at acceptance and never changed; no rule → no offer (escalated), against real
 * PostgreSQL.
 */
describe('Courier pay (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let finance: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const addRule = (body: object, auth: Auth = finance) =>
    http().post('/api/v1/admin/courier-payout-rules').set(auth).send(body);

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /** Own market and shop (fixture market pay 600.00 YER), one online courier, an accepted order. */
  async function searching(dropoff?: { lat: number; lng: number }) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(
      priced.shop,
      priced.productId,
      dropoff ? { location: dropoff } : {},
    );
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    return { ...priced, ...placed, courier, delivery };
  }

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
  });

  afterAll(async () => {
    await app.close();
  });

  it('the offer shows the zone pay; acceptance keeps it after a rule change; earnings list it', async () => {
    // The customer is about 1.5 km north of the branch, so the per-km part counts.
    const t = await searching({ lat: CRATER.lat + 0.0135, lng: CRATER.lng });
    // The delivery carries the order's zone; the zone rule beats the market default.
    expect(t.delivery.serviceAreaId).toBe(t.geo.areaId);
    const zone = await addRule({
      scope: 'SERVICE_AREA',
      scopeId: t.geo.areaId,
      strategy: 'BASE_PLUS_DISTANCE',
      baseMinor: '40000',
      perKmMinor: '10000',
      fixture: true,
    }).expect(201);
    expect(zone.body.data).toMatchObject({ version: 1, marketId: t.geo.marketId });
    const trip = tripDistance(
      { lat: t.delivery.pickupLat, lng: t.delivery.pickupLng },
      { lat: t.delivery.dropoffLat, lng: t.delivery.dropoffLng },
    );
    expect(trip.meters).toBeGreaterThan(1400);
    expect(trip.meters).toBeLessThan(1600);
    const expected = payoutAmount(
      { strategy: 'BASE_PLUS_DISTANCE', baseMinor: 40000n, perKmMinor: 10000n },
      trip.meters,
    );

    await dispatch.startDue(t.delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.delivery.id, status: 'PENDING' },
    });
    expect(offer).toMatchObject({
      courierId: t.courier.userId,
      payoutMinor: expected,
      payoutRuleId: zone.body.data.id,
      payoutRuleVersion: 1,
    });
    const view = await http().get('/api/v1/courier/offers/current').set(t.courier.auth).expect(200);
    expect(view.body.data).toMatchObject({
      payoutMinor: expected.toString(),
      tripDistanceM: trip.meters,
      currencyExponent: 2,
    });

    // Finance lowers the zone pay while the offer is open: the courier gets what they were shown.
    await addRule({
      scope: 'SERVICE_AREA',
      scopeId: t.geo.areaId,
      strategy: 'FIXED',
      baseMinor: '100',
      fixture: true,
    }).expect(201);
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(t.courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.delivery.id, status: 'ACTIVE' },
    });
    expect(assignment).toMatchObject({
      payoutMinor: expected,
      payoutRuleId: zone.body.data.id,
      payoutRuleVersion: 1,
    });
    const card = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(card.body.data.payoutMinor).toBe(expected.toString());

    // The pay shown and accepted is fixed in the database (D-011).
    await expect(
      prisma.$executeRaw`UPDATE delivery_assignments SET payout_minor = 1 WHERE id = ${assignment.id}::uuid`,
    ).rejects.toThrow(/courier pay is fixed/);
    await expect(
      prisma.$executeRaw`UPDATE delivery_offers SET payout_rule_version = 2 WHERE id = ${offer.id}::uuid`,
    ).rejects.toThrow(/courier pay is fixed/);

    // Delivered: the pay appears in the courier's earnings.
    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const before = await http()
      .get(`/api/v1/courier/earnings?since=${since}`)
      .set(t.courier.auth)
      .expect(200);
    expect(before.body.data).toMatchObject({ count: 0, totalMinor: '0', currency: 'YER' });
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.delivery.id, step).expect(200);
    }
    await act(t.courier.auth, t.delivery.id, 'delivered', {
      collectedMinor: t.delivery.expectedCashMinor.toString(),
    }).expect(200);
    const after = await http()
      .get(`/api/v1/courier/earnings?since=${encodeURIComponent(since)}`)
      .set(t.courier.auth)
      .expect(200);
    expect(after.body.data).toMatchObject({
      count: 1,
      totalMinor: expected.toString(),
      currencyExponent: 2,
      deliveries: [{ deliveryId: t.delivery.id, payoutMinor: expected.toString() }],
    });
    // Too far back, or not a courier.
    const old = new Date(Date.now() - 40 * 86_400_000).toISOString();
    await http().get(`/api/v1/courier/earnings?since=${old}`).set(t.courier.auth).expect(400);
    await http().get(`/api/v1/courier/earnings?since=${since}`).set(ops).expect(403);
  });

  it('without a pay rule nobody is offered: escalated, manual assignment refused, offered once Finance adds one', async () => {
    const t = await searching();
    const rules = await http()
      .get(`/api/v1/admin/courier-payout-rules?marketId=${t.geo.marketId}`)
      .set(ops)
      .expect(200);
    const marketRule = rules.body.data.find((r: { scope: string }) => r.scope === 'MARKET');
    // An active market keeps a market-wide rule: Finance cannot end the last one.
    const kept = await http()
      .post(`/api/v1/admin/courier-payout-rules/${marketRule.id}/retire`)
      .set(finance);
    expect([kept.status, kept.body.error.code]).toEqual([409, 'PAYOUT_MARKET_RULE_REQUIRED']);
    // A rule that lapsed anyway (its end date set when the market was not active, say).
    await prisma.$executeRaw`UPDATE courier_payout_rules SET valid_until = now() WHERE id = ${marketRule.id}::uuid`;

    expect(await dispatch.startDue(t.delivery.id)).toBe(true);
    expect(await prisma.deliveryOffer.count({ where: { deliveryId: t.delivery.id } })).toBe(0);
    const escalated = await prisma.delivery.findUniqueOrThrow({ where: { id: t.delivery.id } });
    expect([escalated.status, escalated.escalationReason]).toEqual([
      'SEARCHING',
      'PAYOUT_NOT_CONFIGURED',
    ]);
    expect(escalated.escalatedAt).not.toBeNull();
    const assign = () =>
      http()
        .post(`/api/v1/admin/deliveries/${t.delivery.id}/assign`)
        .set(ops)
        .send({ courierId: t.courier.userId, reason: 'No courier accepted' });
    const refused = await assign();
    expect([refused.status, refused.body.error.code]).toEqual([422, 'PAYOUT_NOT_CONFIGURED']);
    expect(await prisma.deliveryAssignment.count({ where: { deliveryId: t.delivery.id } })).toBe(0);

    // Finance adds a city rule: the next search step offers it with that pay.
    const city = await addRule({
      scope: 'CITY',
      scopeId: t.geo.cityId,
      strategy: 'FIXED',
      baseMinor: '55000',
      fixture: true,
    }).expect(201);
    expect(await dispatch.offerNext(t.delivery.id)).not.toBeNull();
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.delivery.id, status: 'PENDING' },
    });
    expect([offer.payoutMinor, offer.payoutRuleId]).toEqual([55000n, city.body.data.id]);

    // Operations may now assign: the pay is resolved at assignment.
    await assign().expect(200);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    expect(assignment).toMatchObject({
      payoutMinor: 55000n,
      payoutRuleId: city.body.data.id,
      payoutRuleVersion: 1,
    });
  });

  it('rules: Finance only, validated, versioned in parallel, immutable, retired once', async () => {
    const geo = await world.geography(ops);
    const base = { scope: 'CITY', scopeId: geo.cityId, strategy: 'FIXED', baseMinor: '50000' };
    await addRule(base, ops).expect(403);
    await addRule({ ...base, perKmMinor: '10' }).expect(400);
    await addRule({ ...base, strategy: 'BASE_PLUS_DISTANCE' }).expect(400);
    await addRule({ ...base, baseMinor: '-1' }).expect(400);
    await addRule({ ...base, validFrom: '2020-01-01T00:00:00Z' }).expect(400);
    // Finance picks the scope by name without geo.manage: the market's cities and zones.
    const scopes = await http()
      .get(`/api/v1/admin/courier-payout-rules/scopes?marketId=${geo.marketId}`)
      .set(finance)
      .expect(200);
    expect(scopes.body.data).toMatchObject({
      marketId: geo.marketId,
      currency: 'YER',
      currencyExponent: 2,
    });
    expect(scopes.body.data.cities.map((c: { id: string }) => c.id)).toEqual([geo.cityId]);
    expect(scopes.body.data.areas.map((a: { id: string }) => a.id)).toEqual([geo.areaId]);
    const customer = await world.customer();
    await http()
      .get(`/api/v1/admin/courier-payout-rules/scopes?marketId=${geo.marketId}`)
      .set(customer.auth)
      .expect(403);
    const missing = await addRule({ ...base, scopeId: randomUUID() }).expect(404);
    expect(missing.body.error.code).toBe('PAYOUT_SCOPE_NOT_FOUND');

    const parallel = await Promise.all([addRule(base), addRule(base), addRule(base)]);
    expect(parallel.map((r) => r.status)).toEqual([201, 201, 201]);
    expect(parallel.map((r) => r.body.data.version as number).sort()).toEqual([1, 2, 3]);
    const id = parallel[0]!.body.data.id as string;

    await expect(
      prisma.$executeRaw`UPDATE courier_payout_rules SET base_minor = 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM courier_payout_rules WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/permission denied|immutable/);
    const retired = await http()
      .post(`/api/v1/admin/courier-payout-rules/${id}/retire`)
      .set(finance)
      .expect(200);
    const again = await http()
      .post(`/api/v1/admin/courier-payout-rules/${id}/retire`)
      .set(finance)
      .expect(200);
    expect(again.body.data.validUntil).toBe(retired.body.data.validUntil);
    const audit = await prisma.auditLog.count({
      where: { resourceType: 'courier_payout_rule', resourceId: id },
    });
    expect(audit).toBe(2);
  });
});
