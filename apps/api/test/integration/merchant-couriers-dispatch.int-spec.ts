import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-011 (slice A), D-014 dispatch: who is offered what on each leg, the fallback of
 * STORE_FIRST_THEN_PLATFORM to platform couriers, and the refusals around them. Every order here
 * is 1 × 1,200.00 + 500.00 delivery = 1,700.00 YER (170,000 minor units).
 */
describe('Merchant couriers: dispatch and fallback (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let couriers: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  /** `meters` north of the branch. */
  const north = (meters: number) => ({ lat: CRATER.lat + meters / 111_320, lng: CRATER.lng });

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);
  const acceptOffer = (auth: Auth, offerId: string) =>
    http()
      .post(`/api/v1/courier/offers/${offerId}/accept`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send({});
  const declineOffer = (auth: Auth, offerId: string) =>
    http().post(`/api/v1/courier/offers/${offerId}/decline`).set(auth);
  const assign = (auth: Auth, deliveryId: string, courierId: string) =>
    http()
      .post(`/api/v1/admin/deliveries/${deliveryId}/assign`)
      .set(auth)
      .send({ courierId, reason: 'Chosen by phone' });
  const assignable = async (deliveryId: string) =>
    (
      await http()
        .get(`/api/v1/admin/deliveries/${deliveryId}/assignable-couriers`)
        .set(ops)
        .expect(200)
    ).body.data as { userId?: string; courierId?: string }[];
  const toPlatform = (auth: Auth, deliveryId: string, expectedVersion: number) =>
    http()
      .post(`/api/v1/admin/deliveries/${deliveryId}/platform-leg`)
      .set(auth)
      .send({ reason: 'No store courier answers the phone', expectedVersion });

  const delivery = (id: string) => prisma.delivery.findUniqueOrThrow({ where: { id } });
  const pendingOffer = (deliveryId: string) =>
    prisma.deliveryOffer.findFirst({ where: { deliveryId, status: 'PENDING' } });
  const ownership = (deliveryId: string) =>
    prisma.deliveryFeeOwnershipChange.findMany({ where: { deliveryId } });
  const legEvents = (deliveryId: string) =>
    prisma.outboxMessage.findMany({
      where: { aggregateId: deliveryId, eventType: 'delivery.leg_changed' },
    });
  const agePendingOffer = (offerId: string) =>
    prisma.$executeRaw`UPDATE delivery_offers SET expires_at = now() - interval '1 second' WHERE id = ${offerId}::uuid`;
  const ageLeg = (deliveryId: string, minutes: number) =>
    prisma.$executeRaw`UPDATE deliveries SET leg_started_at = now() - make_interval(mins => ${minutes}::int), searching_since = now() - make_interval(mins => ${minutes}::int) WHERE id = ${deliveryId}::uuid`;

  /** A new market and shop whose only branch delivers in `mode`. */
  async function shopIn(
    mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
  ): Promise<Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>> {
    const priced = await orders.pricedShop(ops);
    if (mode !== 'PLATFORM_ONLY') await couriers.setMode(ops, priced.shop.storeId, mode);
    return priced;
  }
  type Priced = Awaited<ReturnType<typeof shopIn>>;

  /** One accepted order of the shop, with the search started. */
  async function searching(priced: Priced) {
    const placed = await orders.placeOrder(priced.shop, priced.productId, {});
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    return { ...placed, deliveryId: d.id };
  }

  const platformCourier = (priced: Priced, meters: number) =>
    world.courier(ops, priced.geo.cityId, { online: true, location: north(meters) });
  const storeCourier = (priced: Priced, meters: number, storeIds?: string[]) =>
    couriers.merchantCourier(ops, priced.shop, { location: north(meters), storeIds });
  /** A courier of another merchant of the same market, online next to this branch. */
  async function otherMerchantCourier(priced: Priced, meters: number) {
    const other = await world.merchantWithStore(ops, priced.geo);
    return couriers.merchantCourier(ops, other, { location: north(meters) });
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
    couriers = merchantCouriers(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('PLATFORM_ONLY: only platform couriers, even when a merchant courier is nearer', async () => {
    const priced = await shopIn('PLATFORM_ONLY');
    const own = await storeCourier(priced, 50);
    const platform = await platformCourier(priced, 900);
    const t = await searching(priced);
    const offer = (await pendingOffer(t.deliveryId))!;
    expect([offer.courierId, offer.leg, offer.payoutMinor]).toEqual([
      platform.userId,
      'PLATFORM',
      60000n,
    ]);
    const list = await assignable(t.deliveryId);
    expect(JSON.stringify(list)).not.toContain(own.userId);
    const refused = await assign(ops, t.deliveryId, own.userId);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    expect((await delivery(t.deliveryId)).leg).toBe('PLATFORM');
    expect(await ownership(t.deliveryId)).toEqual([]);
  });

  it('STORE_ONLY: only the merchant’s own couriers of the branch, unpaid, and never a fallback', async () => {
    const priced = await shopIn('PLATFORM_ONLY');
    const otherBranch = await couriers.addBranch(ops, priced.shop.merchantId, priced.geo.cityId);
    await couriers.setMode(ops, priced.shop.storeId, 'STORE_ONLY');
    const platform = await platformCourier(priced, 30);
    const stranger = await otherMerchantCourier(priced, 40);
    const elsewhere = await storeCourier(priced, 50, [otherBranch]);
    const own = await storeCourier(priced, 900, [priced.shop.storeId]);
    const t = await searching(priced);

    const offer = (await pendingOffer(t.deliveryId))!;
    expect([offer.courierId, offer.leg, offer.payoutMinor, offer.payoutRuleId]).toEqual([
      own.userId,
      'STORE',
      null,
      null,
    ]);
    const view = await http().get('/api/v1/courier/offers/current').set(own.auth).expect(200);
    expect(view.body.data).toMatchObject({ leg: 'STORE', cashToCollectMinor: '170000' });
    expect(view.body.data.payoutMinor).toBeNull();
    expect(view.body.data.employerName).toMatch(/^Shop /);

    const list = await assignable(t.deliveryId);
    const listed = JSON.stringify(list);
    expect(listed).toContain(own.userId);
    for (const other of [platform, stranger, elsewhere]) {
      expect(listed).not.toContain(other.userId);
      const refused = await assign(ops, t.deliveryId, other.userId);
      expect([refused.status, refused.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    }

    // Declining leaves nobody: the delivery waits for the store, escalates, never leaves it.
    await declineOffer(own.auth, offer.id).expect(200);
    expect(await pendingOffer(t.deliveryId)).toBeNull();
    await ageLeg(t.deliveryId, 30);
    await dispatch.offerNext(t.deliveryId);
    await dispatch.sweep();
    const d = await delivery(t.deliveryId);
    expect([d.status, d.leg, d.escalationReason]).toEqual(['SEARCHING', 'STORE', 'SEARCH_TIMEOUT']);
    expect(await pendingOffer(t.deliveryId)).toBeNull();
    expect(await ownership(t.deliveryId)).toEqual([]);
    const staff = await toPlatform(ops, t.deliveryId, d.version);
    expect([staff.status, staff.body.error.code]).toEqual([409, 'DELIVERY_NOT_ON_STORE_LEG']);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET leg = 'PLATFORM', version = version + 1 WHERE id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow();
  });

  it('NO_STORE_COURIER: a STORE_FIRST branch without couriers goes to the platform at once', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    const platform = await platformCourier(priced, 200);
    const t = await searching(priced);
    const d = await delivery(t.deliveryId);
    expect([d.status, d.leg, d.mode, d.offersMade]).toEqual([
      'SEARCHING',
      'PLATFORM',
      'STORE_FIRST_THEN_PLATFORM',
      1,
    ]);
    const offer = (await pendingOffer(t.deliveryId))!;
    expect([offer.courierId, offer.leg, offer.payoutMinor]).toEqual([
      platform.userId,
      'PLATFORM',
      60000n,
    ]);
    const rows = await ownership(t.deliveryId);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      orderId: t.orderId,
      merchantId: priced.shop.merchantId,
      fromOwner: 'MERCHANT',
      toOwner: 'PLATFORM',
      deliveryFeeMinor: 50000n,
      currency: 'YER',
      reason: 'NO_STORE_COURIER',
      actorType: 'SYSTEM',
      actorId: null,
    });
    const events = await legEvents(t.deliveryId);
    expect(events.map((e) => e.payload)).toEqual([
      {
        deliveryId: t.deliveryId,
        orderId: t.orderId,
        fromLeg: 'STORE',
        toLeg: 'PLATFORM',
        reason: 'NO_STORE_COURIER',
      },
    ]);
    // The customer's confirmed total does not change.
    const order = await prisma.order.findUniqueOrThrow({ where: { id: t.orderId } });
    expect([order.payableMinor, order.deliveryFeeMinor]).toEqual([170000n, 50000n]);
    expect(d.expectedCashMinor).toBe(170000n);
  });

  it('STORE_LEG_DECLINED: every store courier declined, so platform couriers are asked', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    const own = await storeCourier(priced, 700);
    const platform = await platformCourier(priced, 100);
    const t = await searching(priced);
    const first = (await pendingOffer(t.deliveryId))!;
    expect([first.courierId, first.leg]).toEqual([own.userId, 'STORE']);
    await declineOffer(own.auth, first.id).expect(200);

    const d = await delivery(t.deliveryId);
    expect([d.leg, d.offersMade, d.escalatedAt]).toEqual(['PLATFORM', 1, null]);
    const next = (await pendingOffer(t.deliveryId))!;
    expect([next.courierId, next.leg]).toEqual([platform.userId, 'PLATFORM']);
    expect((await ownership(t.deliveryId)).map((r) => r.reason)).toEqual(['STORE_LEG_DECLINED']);
    // The store courier is not part of the platform leg.
    const refused = await assign(ops, t.deliveryId, own.userId);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET leg = 'STORE', version = version + 1 WHERE id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow();
  });

  it('STORE_LEG_TIMEOUT by minutes: two workers move it exactly once', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    // Approved but offline: the delivery waits for the store, within the limit.
    await couriers.merchantCourier(ops, priced.shop);
    const t = await searching(priced);
    expect((await delivery(t.deliveryId)).leg).toBe('STORE');
    expect(await pendingOffer(t.deliveryId)).toBeNull();
    await ageLeg(t.deliveryId, 4);
    await dispatch.offerNext(t.deliveryId);
    expect((await delivery(t.deliveryId)).leg).toBe('STORE');

    const platform = await platformCourier(priced, 200);
    await ageLeg(t.deliveryId, 6);
    await Promise.all([
      dispatch.offerNext(t.deliveryId),
      dispatch.offerNext(t.deliveryId),
      dispatch.sweep(),
    ]);
    const d = await delivery(t.deliveryId);
    expect([d.leg, d.offersMade, d.escalatedAt]).toEqual(['PLATFORM', 1, null]);
    expect((await ownership(t.deliveryId)).map((r) => r.reason)).toEqual(['STORE_LEG_TIMEOUT']);
    expect(await legEvents(t.deliveryId)).toHaveLength(1);
    const offers = await prisma.deliveryOffer.findMany({ where: { deliveryId: t.deliveryId } });
    expect(offers.map((o) => [o.courierId, o.status])).toEqual([[platform.userId, 'PENDING']]);
    expect(
      await prisma.deliveryStatusHistory.count({
        where: { deliveryId: t.deliveryId, reasonCode: 'STORE_LEG_TIMEOUT' },
      }),
    ).toBe(1);
  });

  it('STORE_LEG_TIMEOUT by offers: the dispatch.store_leg policy of the market applies', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    await orders.setPolicy(ops, 'dispatch.store_leg', 'MARKET', priced.geo.marketId, {
      maxOffers: 1,
      maxMinutes: 60,
    });
    const own = await storeCourier(priced, 100);
    const platform = await platformCourier(priced, 200);
    const t = await searching(priced);
    const first = (await pendingOffer(t.deliveryId))!;
    expect(first.courierId).toBe(own.userId);
    // An expired offer is not a decline; the one allowed offer was used.
    await agePendingOffer(first.id);
    await dispatch.expireOffer(first.id);
    expect((await pendingOffer(t.deliveryId))?.courierId).toBe(platform.userId);
    expect((await ownership(t.deliveryId)).map((r) => r.reason)).toEqual(['STORE_LEG_TIMEOUT']);
  });

  it('STAFF: an explicit, versioned, audited move to the platform leg', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    const own = await storeCourier(priced, 100);
    const platform = await platformCourier(priced, 200);
    const t = await searching(priced);
    const storeOffer = (await pendingOffer(t.deliveryId))!;
    expect(storeOffer.courierId).toBe(own.userId);
    // A platform courier cannot be assigned while the delivery is on the store leg.
    const early = await assign(ops, t.deliveryId, platform.userId);
    expect([early.status, early.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    const { version } = await delivery(t.deliveryId);
    const stale = await toPlatform(ops, t.deliveryId, version + 1);
    expect([stale.status, stale.body.error.code]).toEqual([409, 'DELIVERY_VERSION_CONFLICT']);
    const support = await world.staff('FINANCE');
    await toPlatform(support, t.deliveryId, version).expect(403);

    const moved = await toPlatform(ops, t.deliveryId, version).expect(200);
    expect(moved.body.data).toEqual({
      deliveryId: t.deliveryId,
      leg: 'PLATFORM',
      version: version + 1,
    });
    expect(
      (await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: storeOffer.id } })).status,
    ).toBe('WITHDRAWN');
    const late = await acceptOffer(own.auth, storeOffer.id);
    expect([late.status, late.body.error.code]).toEqual([409, 'OFFER_NOT_AVAILABLE']);
    expect((await pendingOffer(t.deliveryId))?.courierId).toBe(platform.userId);
    const rows = await ownership(t.deliveryId);
    expect(rows.map((r) => [r.reason, r.actorType, r.actorId !== null])).toEqual([
      ['STAFF', 'ADMIN', true],
    ]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.moved_to_platform_leg', resourceId: t.deliveryId },
      }),
    ).toBe(1);
    const again = await toPlatform(ops, t.deliveryId, version + 1);
    expect([again.status, again.body.error.code]).toEqual([409, 'DELIVERY_NOT_ON_STORE_LEG']);
    expect(await legEvents(t.deliveryId)).toHaveLength(1);
  });

  it('acceptance re-checks the branch scope and the employment under the courier lock', async () => {
    const priced = await shopIn('PLATFORM_ONLY');
    const otherBranch = await couriers.addBranch(ops, priced.shop.merchantId, priced.geo.cityId);
    await couriers.setMode(ops, priced.shop.storeId, 'STORE_ONLY');
    const own = await storeCourier(priced, 100, [priced.shop.storeId]);
    const t = await searching(priced);
    const offer = (await pendingOffer(t.deliveryId))!;
    // The scope changes while the offer is open.
    await prisma.$executeRaw`UPDATE courier_profile_stores SET store_id = ${otherBranch}::uuid WHERE user_id = ${own.userId}::uuid`;
    const refused = await acceptOffer(own.auth, offer.id);
    expect([refused.status, refused.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    expect((await delivery(t.deliveryId)).status).toBe('SEARCHING');
    await prisma.$executeRaw`UPDATE courier_profile_stores SET store_id = ${priced.shop.storeId}::uuid WHERE user_id = ${own.userId}::uuid`;
    await acceptOffer(own.auth, offer.id).expect(200);

    // Holding a delivery: the employment cannot be ended.
    const held = await http()
      .post(`${couriers.base(priced.shop.merchantId)}/${own.userId}/end`)
      .set(priced.shop.owner)
      .send({ reason: 'Season over' });
    expect([held.status, held.body.error.code]).toEqual([409, 'COURIER_HAS_ACTIVE_DELIVERY']);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'ACTIVE' },
    });
    expect([assignment.leg, assignment.payoutMinor]).toEqual(['STORE', null]);
  });

  it('release before pickup: offered to another courier of the leg; the fee never moves', async () => {
    const shop = await shopIn('STORE_ONLY');
    const a = await storeCourier(shop, 100);
    const b = await storeCourier(shop, 500);
    await platformCourier(shop, 50);
    const t = await searching(shop);
    const offer = (await pendingOffer(t.deliveryId))!;
    expect(offer.courierId).toBe(a.userId);
    await acceptOffer(a.auth, offer.id).expect(200);
    await act(a.auth, t.deliveryId, 'release', { reason: 'Flat tyre' }).expect(200);
    const next = (await pendingOffer(t.deliveryId))!;
    expect([next.courierId, next.leg]).toEqual([b.userId, 'STORE']);
    await declineOffer(b.auth, next.id).expect(200);
    expect(await pendingOffer(t.deliveryId)).toBeNull(); // never the platform courier
    expect((await delivery(t.deliveryId)).leg).toBe('STORE');
    expect(await ownership(t.deliveryId)).toEqual([]);
  });

  it('release on a STORE_FIRST leg: waits for the store until the limit, then falls back', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    const own = await storeCourier(priced, 100);
    const platform = await platformCourier(priced, 200);
    const t = await searching(priced);
    const offer = (await pendingOffer(t.deliveryId))!;
    await acceptOffer(own.auth, offer.id).expect(200);
    await act(own.auth, t.deliveryId, 'release', { reason: 'Flat tyre' }).expect(200);
    // Releasing is not declining an offer: the store leg goes on until its limit.
    expect((await delivery(t.deliveryId)).leg).toBe('STORE');
    expect(await pendingOffer(t.deliveryId)).toBeNull();
    await ageLeg(t.deliveryId, 6);
    await dispatch.offerNext(t.deliveryId);
    expect((await pendingOffer(t.deliveryId))?.courierId).toBe(platform.userId);
    expect((await ownership(t.deliveryId)).map((r) => r.reason)).toEqual(['STORE_LEG_TIMEOUT']);
  });

  it('after pickup, custody moves only to a courier of the same leg', async () => {
    const priced = await shopIn('PLATFORM_ONLY');
    await couriers.setMode(ops, priced.shop.storeId, 'STORE_ONLY');
    const a = await storeCourier(priced, 100);
    const t = await searching(priced);
    const offer = (await pendingOffer(t.deliveryId))!;
    await acceptOffer(a.auth, offer.id).expect(200);
    await orders.merchant(priced.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, t.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(a.auth, t.deliveryId, step).expect(200);
    }
    const b = await storeCourier(priced, 300);
    const platform = await platformCourier(priced, 200);
    const stranger = await otherMerchantCourier(priced, 200);
    const assignmentId = (await delivery(t.deliveryId)).assignmentId!;
    const reassign = (courierId: string) =>
      http().post(`/api/v1/admin/deliveries/${t.deliveryId}/reassign`).set(ops).send({
        courierId,
        expectedAssignmentId: assignmentId,
        reason: 'Motorbike broke down',
        evidence: 'Both couriers confirmed the handover by phone',
      });
    for (const other of [platform, stranger]) {
      const refused = await reassign(other.userId);
      expect([refused.status, refused.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    }
    await reassign(b.userId).expect(200);
    const rows = await prisma.deliveryAssignment.findMany({
      where: { deliveryId: t.deliveryId },
      orderBy: { assignedAt: 'asc' },
    });
    expect(rows.map((r) => [r.courierId, r.status, r.leg, r.payoutMinor])).toEqual([
      [a.userId, 'TRANSFERRED', 'STORE', null],
      [b.userId, 'ACTIVE', 'STORE', null],
    ]);
  });

  it('the database refuses a courier of the wrong leg, a paid store offer and edits of fee moves', async () => {
    const priced = await shopIn('STORE_FIRST_THEN_PLATFORM');
    await storeCourier(priced, 100);
    const platform = await platformCourier(priced, 200);
    const t = await searching(priced);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET status = 'ASSIGNED', courier_id = ${platform.userId}::uuid,
        version = version + 1 WHERE id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow(/leg/);
    await expect(
      prisma.$executeRaw`INSERT INTO delivery_offers (id, delivery_id, courier_id, leg, distance_m, expires_at)
        VALUES (${randomUUID()}::uuid, ${t.deliveryId}::uuid, ${platform.userId}::uuid, 'PLATFORM', 1, now() + interval '1 minute')`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE delivery_offers SET payout_minor = 1, payout_rule_id = ${randomUUID()}::uuid,
        payout_rule_version = 1 WHERE delivery_id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET mode = 'STORE_ONLY', version = version + 1 WHERE id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow();

    await agePendingOffer((await pendingOffer(t.deliveryId))!.id);
    await ageLeg(t.deliveryId, 6);
    await dispatch.sweep();
    const [change] = await ownership(t.deliveryId);
    expect(change).toBeDefined();
    await expect(
      prisma.$executeRaw`UPDATE delivery_fee_ownership_changes SET delivery_fee_minor = 1 WHERE id = ${change!.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`DELETE FROM delivery_fee_ownership_changes WHERE id = ${change!.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`INSERT INTO delivery_fee_ownership_changes (id, delivery_id, order_id, merchant_id,
          from_owner, to_owner, delivery_fee_minor, currency, reason, actor_type)
        VALUES (${randomUUID()}::uuid, ${t.deliveryId}::uuid, ${t.orderId}::uuid, ${priced.shop.merchantId}::uuid,
          'MERCHANT', 'PLATFORM', 50000, 'YER', 'STORE_LEG_TIMEOUT', 'SYSTEM')`,
    ).rejects.toThrow();
  });
});
