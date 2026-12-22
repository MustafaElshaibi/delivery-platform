import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { DeliveryMetrics } from '../../src/modules/delivery/infrastructure/delivery-metrics.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** ~0.0045° of latitude ≈ 500 m. */
const north = (metres: number) => ({ lat: CRATER.lat + (metres / 500) * 0.0045, lng: CRATER.lng });

/**
 * T-DELIVERY-003/004 and T-SEC-003 (D-008, D-012, D-023): candidate selection, sequential offers,
 * expiry, escalation and atomic acceptance against real PostgreSQL/PostGIS.
 */
describe('Dispatch (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let productId: string;
  const http = () => world.http();

  /** An accepted order whose delivery is SEARCHING (dispatch started by the service). */
  async function searchingDelivery(
    where: { shop: { storeId: string; owner: Auth }; productId: string } = { shop, productId },
  ) {
    const placed = await orders.placeOrder(where.shop, where.productId);
    await orders.merchant(where.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    return { ...placed, deliveryId: d.id };
  }

  const offerOf = async (deliveryId: string) =>
    prisma.deliveryOffer.findFirst({ where: { deliveryId, status: 'PENDING' } });

  const acceptOffer = (auth: Auth, offerId: string, key = `k-${randomUUID()}`) =>
    http()
      .post(`/api/v1/courier/offers/${offerId}/accept`)
      .set(auth)
      .set('Idempotency-Key', key)
      .send({});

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
    const priced = await orders.pricedShop(ops);
    geo = priced.geo;
    shop = priced.shop;
    productId = priced.productId;
  });

  afterAll(async () => {
    await app.close();
  });

  it('offers the nearest eligible courier; skips offline, stale, busy and other-market couriers', async () => {
    const near = await world.courier(ops, geo.cityId, { online: true, location: north(500) });
    const farther = await world.courier(ops, geo.cityId, { online: true, location: north(1000) });
    const offline = await world.courier(ops, geo.cityId, { online: true, location: north(100) });
    await http()
      .put('/api/v1/courier/me/availability')
      .set(offline.auth)
      .send({ available: false })
      .expect(200);
    const stale = await world.courier(ops, geo.cityId, { online: true, location: north(200) });
    await prisma.$executeRaw`UPDATE courier_locations SET recorded_at = now() - interval '5 minutes' WHERE courier_id = ${stale.userId}::uuid`;
    const otherGeo = await world.geography(ops);
    const otherMarket = await world.courier(ops, otherGeo.cityId, {
      online: true,
      location: north(50),
    });

    const { customer, deliveryId } = await searchingDelivery();
    expect(await dispatch.startDue(deliveryId)).toBe(true);
    expect(await dispatch.startDue(deliveryId)).toBe(false); // idempotent
    const first = await offerOf(deliveryId);
    expect(first?.courierId).toBe(near.userId);
    expect(first!.distanceM).toBeGreaterThan(400);
    expect(first!.distanceM).toBeLessThan(600);

    // The courier sees the store, distances and cash — never the customer (D-023).
    const view = await http().get('/api/v1/courier/offers/current').set(near.auth).expect(200);
    expect(view.body.data).toMatchObject({
      offerId: first!.id,
      deliveryId,
      cashToCollectMinor: '170000',
      currency: 'YER',
      currencyExponent: 2,
    });
    expect(view.body.data.secondsLeft).toBeGreaterThan(40);
    expect(JSON.stringify(view.body.data)).not.toContain(customer.phone);
    expect(JSON.stringify(view.body.data)).not.toMatch(/blue door|addressDetails|contact/);
    for (const other of [farther, offline, stale, otherMarket]) {
      const none = await http().get('/api/v1/courier/offers/current').set(other.auth).expect(200);
      expect(none.body.data).toBeNull();
    }

    // Declining moves on to the next nearest; the decliner is not asked again.
    await http().post(`/api/v1/courier/offers/${first!.id}/decline`).set(near.auth).expect(200);
    expect((await offerOf(deliveryId))?.courierId).toBe(farther.userId);
    // Expiry (database clock) moves on; nobody else is eligible → no offer.
    const second = (await offerOf(deliveryId))!;
    expect(await dispatch.expireOffer(second.id)).toBe(false); // not yet expired
    await prisma.$executeRaw`UPDATE delivery_offers SET expires_at = now() - interval '1 second' WHERE id = ${second.id}::uuid`;
    const late = await acceptOffer(farther.auth, second.id);
    expect([late.status, late.body.error.code]).toEqual([409, 'OFFER_NOT_AVAILABLE']);
    expect(await dispatch.expireOffer(second.id)).toBe(true);
    // Nobody fresh is left: the courier whose offer only expired is asked again (the decliner is not).
    expect((await offerOf(deliveryId))?.courierId).toBe(farther.userId);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect([d.status, d.offersMade]).toEqual(['SEARCHING', 3]);
  });

  it('widens 3 → 5 → 8 km (policy defaults) only when nobody is closer, and escalates after 5 minutes', async () => {
    // Its own market, so couriers from other tests cannot be closer.
    const local = await orders.pricedShop(ops);
    const outer = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(4000),
    });
    const far = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(7000),
    });
    const tooFar = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(9000),
    });
    const { deliveryId } = await searchingDelivery({
      shop: local.shop,
      productId: local.productId,
    });
    await dispatch.startDue(deliveryId);
    const offer = await offerOf(deliveryId);
    expect(offer?.courierId).toBe(outer.userId); // inside 5 km, nobody inside 3 km
    await http().post(`/api/v1/courier/offers/${offer!.id}/decline`).set(outer.auth).expect(200);
    const third = await offerOf(deliveryId);
    expect(third?.courierId).toBe(far.userId); // 7 km: inside the 8 km maximum (D-008 default)
    await http().post(`/api/v1/courier/offers/${third!.id}/decline`).set(far.auth).expect(200);
    expect(await offerOf(deliveryId)).toBeNull(); // 9 km is beyond the maximum
    void tooFar;

    await prisma.$executeRaw`UPDATE deliveries SET searching_since = now() - interval '6 minutes' WHERE id = ${deliveryId}::uuid`;
    await dispatch.offerNext(deliveryId);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect([d.escalationReason, d.escalatedAt !== null]).toEqual(['SEARCH_TIMEOUT', true]);
    // The worker's gauge reads this query (T-OPS-002).
    const unassigned = await new DeliveryMetrics(
      prisma,
      { OTEL_ENABLED: false } as never,
      { setContext: () => undefined } as never,
    ).unassigned();
    expect(unassigned.map((r) => r.state).sort()).toEqual(['escalated', 'searching']);
    expect(unassigned.find((r) => r.state === 'escalated')!.count).toBeGreaterThan(0);
    expect(
      await prisma.outboxMessage.count({
        where: { aggregateId: deliveryId, eventType: 'delivery.escalated' },
      }),
    ).toBe(1);
    await dispatch.offerNext(deliveryId); // escalates once
    expect(
      await prisma.outboxMessage.count({
        where: { aggregateId: deliveryId, eventType: 'delivery.escalated' },
      }),
    ).toBe(1);
  });

  it('accepting assigns the courier atomically: one winner among parallel taps (T-SEC-003)', async () => {
    const courier = await world.courier(ops, geo.cityId, { online: true, location: north(300) });
    const { customer, orderId, deliveryId } = await searchingDelivery();
    await dispatch.startDue(deliveryId);
    const offer = (await offerOf(deliveryId))!;
    expect(offer.courierId).toBe(courier.userId);

    const results = await Promise.all(
      Array.from({ length: 6 }, () => acceptOffer(courier.auth, offer.id)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(['OFFER_NOT_AVAILABLE', 'IDEMPOTENCY_IN_PROGRESS']).toContain(r.body.error.code);
    }
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect([d.status, d.courierId]).toEqual(['ASSIGNED', courier.userId]);
    const assignments = await prisma.deliveryAssignment.findMany({ where: { deliveryId } });
    expect(assignments.map((a) => a.status)).toEqual(['ACTIVE']);
    expect(d.assignmentId).toBe(assignments[0]!.id);

    // The same key replays the first answer.
    const k = `k-${randomUUID()}`;
    const other = await world.courier(ops, geo.cityId, { online: true, location: north(300) });
    const { deliveryId: second } = await searchingDelivery();
    await dispatch.startDue(second);
    const o2 = (await offerOf(second))!;
    expect(o2.courierId).toBe(other.userId); // the assigned courier is busy now
    const a1 = await acceptOffer(other.auth, o2.id, k).expect(200);
    const a2 = await acceptOffer(other.auth, o2.id, k).expect(200);
    expect(a2.body.data).toEqual(a1.body.data);

    const view = await http().get(`/api/v1/orders/${orderId}`).set(customer.auth).expect(200);
    expect(view.body.data).toMatchObject({
      customerStatus: 'BEING_PREPARED',
      courierAssigned: true,
      deliveryStatus: 'ASSIGNED',
    });
    // The database refuses a second active delivery for the courier and a second pending offer.
    await expect(
      prisma.$executeRaw`INSERT INTO delivery_offers (id, delivery_id, courier_id, distance_m, expires_at)
        VALUES (${randomUUID()}::uuid, ${second}::uuid, ${courier.userId}::uuid, 1, now() + interval '1 minute'),
               (${randomUUID()}::uuid, ${second}::uuid, ${other.userId}::uuid, 1, now() + interval '1 minute')`,
    ).rejects.toThrow(/one_pending_per/);
  });

  it('re-checks eligibility at acceptance: offline couriers and the cash exposure limit', async () => {
    const courier = await world.courier(ops, geo.cityId, { online: true, location: north(250) });
    const { deliveryId } = await searchingDelivery();
    await dispatch.startDue(deliveryId);
    const offer = (await offerOf(deliveryId))!;
    // Going offline normally withdraws the offer; simulate the race where it has not happened yet.
    await prisma.$executeRaw`UPDATE courier_profiles SET availability = 'OFFLINE' WHERE user_id = ${courier.userId}::uuid`;
    const offline = await acceptOffer(courier.auth, offer.id);
    expect([offline.status, offline.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    await prisma.$executeRaw`UPDATE courier_profiles SET availability = 'AVAILABLE' WHERE user_id = ${courier.userId}::uuid`;

    // A courier-specific limit (Finance) below this delivery's cash refuses the acceptance.
    const finance = await world.staff('FINANCE');
    await orders.setPolicy(finance, 'courier.cash_limit', 'COURIER', courier.userId, {
      limit: { amountMinor: '100000', currency: 'YER' },
    });
    const limited = await acceptOffer(courier.auth, offer.id);
    expect([limited.status, limited.body.error.code]).toEqual([422, 'CASH_EXPOSURE_LIMIT']);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
    expect(d.status).toBe('SEARCHING'); // the refused acceptance changed nothing
    expect((await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe(
      'PENDING',
    );
  });

  it('a STORE_ONLY branch whose merchant has no courier refuses quotes (D-014)', async () => {
    await http()
      .patch(`/api/v1/admin/stores/${shop.storeId}/admin-settings`)
      .set(ops)
      .send({ deliveryMode: 'STORE_ONLY' })
      .expect(200);
    try {
      const c = await world.customer();
      await http()
        .post('/api/v1/cart/items')
        .set(c.auth)
        .send({ storeId: shop.storeId, productId, quantity: 1 })
        .expect(201);
      const addressId = (
        await http()
          .post('/api/v1/me/addresses')
          .set(c.auth)
          .send({
            label: 'Home',
            region: 'Aden',
            city: 'Aden',
            district: 'Crater',
            details: 'Crater, near the old market',
            location: CRATER,
            marketId: await world.storeMarket(shop.storeId),
          })
          .expect(201)
      ).body.data.id as string;
      const quote = await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId, paymentMethod: 'CASH' });
      expect([quote.status, quote.body.error.code]).toEqual([422, 'DELIVERY_UNAVAILABLE']);
    } finally {
      await http()
        .patch(`/api/v1/admin/stores/${shop.storeId}/admin-settings`)
        .set(ops)
        .send({ deliveryMode: 'PLATFORM_ONLY' })
        .expect(200);
    }
  });

  it('two deliveries competing for one courier: exactly one offer, no failure', async () => {
    const local = await orders.pricedShop(ops);
    const where = { shop: local.shop, productId: local.productId };
    const a = await searchingDelivery(where);
    const b = await searchingDelivery(where);
    await dispatch.startDue(a.deliveryId); // nobody online yet: SEARCHING without an offer
    await dispatch.startDue(b.deliveryId);
    const courier = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(300),
    });
    const results = await Promise.all([
      dispatch.offerNext(a.deliveryId),
      dispatch.offerNext(b.deliveryId),
    ]);
    expect(results.filter((r) => r !== null)).toHaveLength(1);
    expect(
      await prisma.deliveryOffer.count({ where: { courierId: courier.userId, status: 'PENDING' } }),
    ).toBe(1);
    const sweep = await dispatch.sweep();
    expect(sweep.failed).toBe(0);
  });

  it('an expired offer is retried when nobody else is left; Operations assigns escalated deliveries', async () => {
    const local = await orders.pricedShop(ops);
    const where = { shop: local.shop, productId: local.productId };
    const quiet = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(200),
    });
    const busy = await world.courier(ops, local.geo.cityId, { online: true, location: north(400) });
    const t = await searchingDelivery(where);
    await dispatch.startDue(t.deliveryId);
    const first = (await offerOf(t.deliveryId))!;
    expect(first.courierId).toBe(quiet.userId);
    await prisma.$executeRaw`UPDATE delivery_offers SET expires_at = now() - interval '1 second' WHERE id = ${first.id}::uuid`;
    await dispatch.expireOffer(first.id); // → busy
    const second = (await offerOf(t.deliveryId))!;
    expect(second.courierId).toBe(busy.userId);
    await http().post(`/api/v1/courier/offers/${second.id}/decline`).set(busy.auth).expect(200);
    // Nobody fresh is left: the courier whose offer only expired is asked again; the decliner is not.
    const third = (await offerOf(t.deliveryId))!;
    expect(third.courierId).toBe(quiet.userId);
    await http().post(`/api/v1/courier/offers/${third.id}/decline`).set(quiet.auth).expect(200);
    expect(await offerOf(t.deliveryId)).toBeNull();

    await prisma.$executeRaw`UPDATE deliveries SET searching_since = now() - interval '6 minutes' WHERE id = ${t.deliveryId}::uuid`;
    await dispatch.offerNext(t.deliveryId);
    // Scoped to this test's market: the shared test database keeps other suites' escalations.
    const escalated = await http()
      .get(`/api/v1/admin/deliveries/escalated?marketId=${local.geo.marketId}`)
      .set(ops)
      .expect(200);
    expect(
      escalated.body.data.some((x: { deliveryId: string }) => x.deliveryId === t.deliveryId),
    ).toBe(true);

    const row = escalated.body.data.find(
      (x: { deliveryId: string }) => x.deliveryId === t.deliveryId,
    );
    expect(row.storeName.length).toBeGreaterThan(0);

    // The picker lists exactly the couriers the assignment accepts, nearest first.
    const picker = async () =>
      (
        await http()
          .get(`/api/v1/admin/deliveries/${t.deliveryId}/assignable-couriers`)
          .set(ops)
          .expect(200)
      ).body.data.map((c: { courierId: string }) => c.courierId);
    await http()
      .get(`/api/v1/admin/deliveries/${t.deliveryId}/assignable-couriers`)
      .set(busy.auth)
      .expect(403);
    expect(await picker()).toEqual([quiet.userId, busy.userId]);

    const assign = (courierId: string, auth: Auth = ops) =>
      http()
        .post(`/api/v1/admin/deliveries/${t.deliveryId}/assign`)
        .set(auth)
        .send({ courierId, reason: 'No courier accepted' });
    await assign(busy.userId, busy.auth).expect(403);
    const otherGeo = await world.geography(ops);
    const elsewhere = await world.courier(ops, otherGeo.cityId, {
      online: true,
      location: north(100),
    });
    expect((await assign(elsewhere.userId)).body.error.code).toBe('COURIER_NOT_ELIGIBLE');
    expect(await picker()).not.toContain(elsewhere.userId);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(busy.auth)
      .send({ available: false })
      .expect(200);
    expect((await assign(busy.userId)).body.error.code).toBe('COURIER_NOT_ELIGIBLE');
    expect(await picker()).toEqual([quiet.userId]);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(busy.auth)
      .send({ available: true })
      .expect(200);
    await assign(busy.userId).expect(200);
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect([d.status, d.courierId]).toEqual(['ASSIGNED', busy.userId]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.assigned_manually', resourceId: t.deliveryId },
      }),
    ).toBe(1);
    expect((await assign(quiet.userId)).body.error.code).toBe('DELIVERY_ALREADY_ASSIGNED');

    // The manually assigned courier completes the delivery.
    const step = (action: string, body: object = {}) =>
      http()
        .post(`/api/v1/courier/deliveries/${t.deliveryId}/${action}`)
        .set(busy.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body);
    await orders.merchant(local.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(local.shop.owner, t.orderId, 'ready').expect(200);
    await step('arrived').expect(200);
    await step('picked-up').expect(200);
    await step('departed').expect(200);
    await step('delivered', { collectedMinor: '170000' }).expect(200);
    const order = await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200);
    expect(order.body.data.status).toBe('COMPLETED');
  });

  it('going offline withdraws the pending offer at once and the next courier is asked', async () => {
    const local = await orders.pricedShop(ops);
    const first = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(200),
    });
    const second = await world.courier(ops, local.geo.cityId, {
      online: true,
      location: north(600),
    });
    const t = await searchingDelivery({ shop: local.shop, productId: local.productId });
    await dispatch.startDue(t.deliveryId);
    const offer = (await offerOf(t.deliveryId))!;
    expect(offer.courierId).toBe(first.userId);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(first.auth)
      .send({ available: false })
      .expect(200);
    expect((await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe(
      'WITHDRAWN',
    );
    expect((await offerOf(t.deliveryId))?.courierId).toBe(second.userId);
  });
});
