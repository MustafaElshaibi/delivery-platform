import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** T-DELIVERY-007: custody transfer after pickup and the delivered-later resolution. */
describe('Reassignment after pickup (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  const current = async (auth: Auth) =>
    (await http().get('/api/v1/courier/deliveries/current').set(auth).expect(200)).body.data;

  const assignmentOf = async (deliveryId: string) =>
    (await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } })).assignmentId!;

  const reassign = (
    auth: Auth,
    deliveryId: string,
    courierId: string,
    expectedAssignmentId: string,
    extra: object = {},
  ) =>
    http()
      .post(`/api/v1/admin/deliveries/${deliveryId}/reassign`)
      .set(auth)
      .send({
        courierId,
        expectedAssignmentId,
        reason: 'Motorbike broke down',
        evidence: 'Both couriers confirmed the handover by phone',
        ...extra,
      });

  /** Own market; an order picked up (and, unless `to` says otherwise, on its way). */
  async function pickedUp(
    to: 'assigned' | 'picked-up' | 'departed' = 'departed',
    opts: { pin?: boolean } = {},
  ) {
    const priced = await orders.pricedShop(ops);
    if (opts.pin) {
      await orders.setPolicy(ops, 'delivery.pin_cash_threshold', 'MARKET', priced.geo.marketId, {
        atOrAbove: { amountMinor: '1', currency: 'YER' },
      });
    }
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId, {});
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    const steps = { assigned: [], 'picked-up': ['arrived', 'picked-up'], departed: [] as string[] }[
      to
    ];
    for (const step of to === 'departed' ? ['arrived', 'picked-up', 'departed'] : steps) {
      await act(courier.auth, d.id, step).expect(200);
    }
    const spare = () => world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const expected = d.expectedCashMinor.toString();
    return { ...priced, ...placed, courier, spare, deliveryId: d.id, expected };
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
    support = await world.staff('SUPPORT');
  });

  afterAll(async () => {
    await app.close();
  });

  it('moves custody to a second courier, who delivers; the first loses access', async () => {
    const t = await pickedUp();
    const b = await t.spare();
    const first = await assignmentOf(t.deliveryId);
    const res = await reassign(ops, t.deliveryId, b.userId, first).expect(200);
    expect(res.body.data).toMatchObject({
      fromCourierId: t.courier.userId,
      toCourierId: b.userId,
      deliveryStatus: 'EN_ROUTE',
      paymentStatus: 'EXPECTED',
      expectedCashMinor: t.expected,
    });
    expect(await current(t.courier.auth)).toBeNull();
    expect((await current(b.auth)).status).toBe('EN_ROUTE');
    const stale = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: t.expected,
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'ASSIGNMENT_NOT_CURRENT']);

    // The unreachable-customer waiting rule still applies to the new courier.
    const early = await act(b.auth, t.deliveryId, 'failed', {
      cause: 'CUSTOMER_UNREACHABLE',
      contactAttempts: 2,
    });
    expect([early.status, early.body.error.code]).toEqual([422, 'WAIT_REQUIRED']);

    await act(b.auth, t.deliveryId, 'delivered', { collectedMinor: t.expected }).expect(200);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } });
    expect(payment).toMatchObject({ status: 'COLLECTED', collectedBy: b.userId });
    const rows = await prisma.deliveryAssignment.findMany({
      where: { deliveryId: t.deliveryId },
      orderBy: { assignedAt: 'asc' },
    });
    expect(rows.map((r) => r.status)).toEqual(['TRANSFERRED', 'COMPLETED']);
    // Only the delivering assignment's pay is accrued (the first courier's is an open decision).
    const accrued = await prisma.ledgerTransaction.findMany({
      where: { sourceId: { in: rows.map((r) => r.id) } },
      select: { sourceId: true },
    });
    expect(accrued.map((a) => a.sourceId)).toEqual([rows[1]!.id]);

    const listed = await http()
      .get(`/api/v1/admin/deliveries/${t.deliveryId}/custody-transfers`)
      .set(ops)
      .expect(200);
    expect(listed.body.data).toHaveLength(1);
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'delivery.custody_transferred', resourceId: t.deliveryId },
    });
    expect(audit).not.toBeNull();
    await expect(
      prisma.deliveryCustodyTransfer.update({
        where: { id: res.body.data.id },
        data: { reason: 'rewritten' },
      }),
    ).rejects.toThrow();
  });

  it('refuses before pickup, ineligible couriers, stale screens and missing evidence', async () => {
    const early = await pickedUp('assigned');
    const spare = await early.spare();
    const before = await reassign(
      ops,
      early.deliveryId,
      spare.userId,
      await assignmentOf(early.deliveryId),
    );
    expect([before.status, before.body.error.code]).toEqual([409, 'DELIVERY_NOT_IN_CUSTODY']);

    const t = await pickedUp('picked-up');
    const held = await assignmentOf(t.deliveryId);
    const b = await t.spare();
    const same = await reassign(ops, t.deliveryId, t.courier.userId, held);
    expect([same.status, same.body.error.code]).toEqual([409, 'SAME_COURIER']);
    const stale = await reassign(ops, t.deliveryId, b.userId, randomUUID());
    expect([stale.status, stale.body.error.code]).toEqual([409, 'ASSIGNMENT_NOT_CURRENT']);
    expect((await reassign(ops, t.deliveryId, b.userId, held, { evidence: '' })).status).toBe(400);
    expect((await reassign(t.courier.auth, t.deliveryId, b.userId, held)).status).toBe(403);

    // Another market's courier, an offline one, and one who already holds a delivery.
    const elsewhere = await reassign(ops, t.deliveryId, spare.userId, held);
    expect([elsewhere.status, elsewhere.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    const offline = await world.courier(ops, t.geo.cityId, { online: false });
    const off = await reassign(ops, t.deliveryId, offline.userId, held);
    expect([off.status, off.body.error.code]).toEqual([403, 'COURIER_NOT_ELIGIBLE']);
    const holder = await t.spare();
    const other = await orders.placeOrder(t.shop, t.productId, {});
    await orders.merchant(t.shop.owner, other.orderId, 'accept').expect(200);
    const second = await prisma.delivery.findFirstOrThrow({ where: { orderId: other.orderId } });
    await dispatch.startDue(second.id);
    await http()
      .post(`/api/v1/admin/deliveries/${second.id}/assign`)
      .set(ops)
      .send({ courierId: holder.userId, reason: 'Second delivery' })
      .expect(200);
    const busy = await reassign(ops, t.deliveryId, holder.userId, held);
    expect([busy.status, busy.body.error.code]).toEqual([409, 'COURIER_HAS_ACTIVE_DELIVERY']);

    // Over the cash limit: the same check as an assignment.
    const finance = await world.staff('FINANCE');
    await orders.setPolicy(finance, 'courier.cash_limit', 'MARKET', t.geo.marketId, {
      limit: { amountMinor: '1', currency: 'YER' },
    });
    const over = await reassign(ops, t.deliveryId, b.userId, held);
    expect([over.status, over.body.error.code]).toEqual([422, 'CASH_EXPOSURE_LIMIT']);
    expect(await assignmentOf(t.deliveryId)).toBe(held);
    expect(
      await prisma.deliveryCustodyTransfer.count({ where: { deliveryId: t.deliveryId } }),
    ).toBe(0);
  });

  it('two simultaneous reassignments of one delivery: exactly one wins', async () => {
    const t = await pickedUp();
    const [b, c] = [await t.spare(), await t.spare()];
    const held = await assignmentOf(t.deliveryId);
    const results = await Promise.all([
      reassign(ops, t.deliveryId, b.userId, held),
      reassign(ops, t.deliveryId, c.userId, held),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('ASSIGNMENT_NOT_CURRENT');
    expect(
      await prisma.deliveryAssignment.count({
        where: { deliveryId: t.deliveryId, status: 'ACTIVE' },
      }),
    ).toBe(1);
    expect(
      await prisma.deliveryCustodyTransfer.count({ where: { deliveryId: t.deliveryId } }),
    ).toBe(1);
  });

  it('a reassignment racing the delivery: one of them is refused', async () => {
    const t = await pickedUp();
    const b = await t.spare();
    const held = await assignmentOf(t.deliveryId);
    const [moved, delivered] = await Promise.all([
      reassign(ops, t.deliveryId, b.userId, held),
      act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: t.expected }),
    ]);
    expect([moved.status, delivered.status].sort()).toEqual([200, 409]);
  });

  it('delivered later by support: the order completes with the cash; the delivery stays FAILED', async () => {
    const t = await pickedUp();
    await act(t.courier.auth, t.deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    const resolve = (body: object) =>
      http()
        .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
        .set(support)
        .send({
          resolution: 'DELIVERED_LATER_BY_SUPPORT',
          responsibleParty: 'CUSTOMER',
          note: 'Customer accepted after a call; courier handed it over',
          ...body,
        });
    const noCash = await resolve({});
    expect([noCash.status, noCash.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    expect((await resolve({ resolution: 'LOST', collectedMinor: '1' })).status).toBe(400);

    const short = (BigInt(t.expected) - 100n).toString();
    const done = await resolve({ collectedMinor: short }).expect(200);
    expect(done.body.data).toMatchObject({
      status: 'RESOLVED',
      resolution: 'DELIVERED_LATER_BY_SUPPORT',
    });
    const delivery = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect(delivery.status).toBe('FAILED');
    const order = await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200);
    expect(order.body.data).toMatchObject({ status: 'COMPLETED', customerStatus: 'DELIVERED' });
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } });
    expect(payment).toMatchObject({
      status: 'COLLECTED',
      collectionOutcome: 'SHORT',
      collectedBy: t.courier.userId,
    });
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect(assignment).toMatchObject({ status: 'COMPLETED', endReason: 'DELIVERED' });
    expect((await resolve({ collectedMinor: short })).status).toBe(409);
  });

  it('goods the branch took back cannot be recorded as delivered later', async () => {
    const t = await pickedUp();
    await act(t.courier.auth, t.deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' }).expect(200);
    await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    const res = await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'DELIVERED_LATER_BY_SUPPORT',
        responsibleParty: 'UNDETERMINED',
        note: 'Recorded by mistake',
        collectedMinor: t.expected,
      });
    expect([res.status, res.body.error.code]).toEqual([409, 'RETURN_ALREADY_CONFIRMED']);
  });

  it('delivery PIN: a transfer opens a new confirmation, and a later delivery is support-confirmed', async () => {
    const t = await pickedUp('departed', { pin: true });
    const b = await t.spare();
    await reassign(ops, t.deliveryId, b.userId, await assignmentOf(t.deliveryId)).expect(200);
    const states = async () =>
      (
        await prisma.deliveryConfirmation.findMany({
          where: { deliveryId: t.deliveryId },
          orderBy: { createdAt: 'asc' },
        })
      ).map((c) => [c.status, c.method]);
    expect(await states()).toEqual([
      ['SUPERSEDED', null],
      ['PENDING', null],
    ]);

    await act(b.auth, t.deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'DELIVERED_LATER_BY_SUPPORT',
        responsibleParty: 'UNDETERMINED',
        note: 'Customer confirmed receipt by phone',
        collectedMinor: t.expected,
      })
      .expect(200);
    expect(await states()).toEqual([
      ['SUPERSEDED', null],
      ['CONFIRMED', 'SUPPORT'],
    ]);
  });
});
