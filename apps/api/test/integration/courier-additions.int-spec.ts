import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-012 (D-011): waiting-time, failed-delivery and return-trip pay from Finance-entered
 * rates, plus manual bonuses decided by a second person; recorded only (no ledger posting), shown
 * in the courier's earnings; against real PostgreSQL.
 */
describe('Courier pay additions (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let finance: Auth;
  let finance2: Auth;
  let support: Auth;
  const http = () => world.http();
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const addRule = (body: object, auth: Auth = finance) =>
    http().post('/api/v1/admin/courier-addition-rules').set(auth).send(body);
  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send(body);

  /** Own market and shop, one online courier, an accepted order, the courier assigned and ready. */
  async function assigned() {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    return { ...priced, ...placed, courier, delivery };
  }

  /**
   * The history is append-only for the application role; the test connects as the database owner
   * to move the arrival into the past, which simulates waiting without sleeping.
   */
  async function arrivedMinutesAgo(deliveryId: string, minutes: number) {
    const url = new URL(process.env.MIGRATION_DATABASE_URL!);
    url.search = '';
    const owner = new pg.Client({ connectionString: url.toString() });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query(
        'ALTER TABLE delivery_status_history DISABLE TRIGGER delivery_status_history_immutable',
      );
      await owner.query(
        `UPDATE delivery_status_history SET created_at = now() - make_interval(mins => $2)
          WHERE delivery_id = $1::uuid AND to_status = 'AT_STORE'`,
        [deliveryId, minutes],
      );
      await owner.query(
        'ALTER TABLE delivery_status_history ENABLE TRIGGER delivery_status_history_immutable',
      );
      await owner.query('COMMIT');
    } catch (error) {
      await owner.query('ROLLBACK');
      throw error;
    } finally {
      await owner.end();
    }
  }

  const additionsOf = (deliveryId: string) =>
    prisma.courierPayAddition.findMany({ where: { deliveryId }, orderBy: { kind: 'asc' } });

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
    finance2 = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');
  });

  afterAll(async () => {
    await app.close();
  });

  it('rates are entered by Finance, validated per kind, versioned and immutable', async () => {
    const priced = await orders.pricedShop(ops);
    const scope = { scope: 'MARKET', scopeId: priced.geo.marketId, fixture: true };
    await addRule(
      { ...scope, kind: 'WAITING_TIME', perMinuteMinor: '1000', graceMinutes: 10 },
      ops,
    ).expect(403);
    await addRule({ ...scope, kind: 'WAITING_TIME', perMinuteMinor: '1000' }).expect(400);
    await addRule({ ...scope, kind: 'WAITING_TIME', graceMinutes: 5 }).expect(400);
    await addRule({ ...scope, kind: 'RETURN_TRIP', perMinuteMinor: '1000' }).expect(400);
    await addRule({ ...scope, kind: 'RETURN_TRIP' }).expect(400);
    await addRule({ ...scope, kind: 'RETURN_TRIP', fixedMinor: '0' }).expect(400);
    await addRule({ ...scope, kind: 'BONUS', fixedMinor: '5' }).expect(400);

    const v1 = await addRule({ ...scope, kind: 'RETURN_TRIP', fixedMinor: '2000' }).expect(201);
    const v2 = await addRule({ ...scope, kind: 'RETURN_TRIP', fixedMinor: '2500' }).expect(201);
    expect([v1.body.data.version, v2.body.data.version]).toEqual([1, 2]);
    // Another kind has its own versions.
    const waiting = await addRule({
      ...scope,
      kind: 'WAITING_TIME',
      perMinuteMinor: '1000',
      graceMinutes: 10,
      capMinor: '20000',
    }).expect(201);
    expect(waiting.body.data).toMatchObject({ version: 1, graceMinutes: 10, capMinor: '20000' });

    const listed = await http()
      .get(`/api/v1/admin/courier-addition-rules?marketId=${priced.geo.marketId}`)
      .set(support)
      .expect(200);
    expect(listed.body.data).toHaveLength(3);

    await expect(
      prisma.courierAdditionRule.update({
        where: { id: v1.body.data.id },
        data: { fixedMinor: 1n },
      }),
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.courierAdditionRule.delete({ where: { id: v1.body.data.id } }),
    ).rejects.toThrow();
    const retired = await http()
      .post(`/api/v1/admin/courier-addition-rules/${v1.body.data.id}/retire`)
      .set(finance)
      .expect(200);
    expect(retired.body.data.validUntil).not.toBeNull();
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.addition_rule_created', resourceId: v1.body.data.id },
      }),
    ).toBe(1);
  });

  it('waiting at the branch beyond the grace period is paid at pickup, once, and shows in earnings', async () => {
    const t = await assigned();
    await addRule({
      scope: 'MARKET',
      scopeId: t.geo.marketId,
      fixture: true,
      kind: 'WAITING_TIME',
      perMinuteMinor: '1000',
      graceMinutes: 10,
      capMinor: '20000',
    }).expect(201);
    await act(t.courier.auth, t.delivery.id, 'arrived').expect(200);
    await arrivedMinutesAgo(t.delivery.id, 25);
    await act(t.courier.auth, t.delivery.id, 'picked-up').expect(200);

    const rows = await additionsOf(t.delivery.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({
      kind: 'WAITING_TIME',
      amountMinor: 15000n,
      status: 'APPROVED',
      proposedBy: null,
      courierId: t.courier.userId,
      currency: 'YER',
    });
    expect(rows[0]!.details).toMatchObject({ waitedMinutes: 25, paidMinutes: 15, capped: false });

    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const earnings = await http()
      .get(`/api/v1/courier/earnings?since=${since}`)
      .set(t.courier.auth)
      .expect(200);
    expect(earnings.body.data).toMatchObject({ additionsMinor: '15000', totalMinor: '0' });
    expect(earnings.body.data.additions).toEqual([
      expect.objectContaining({ kind: 'WAITING_TIME', amountMinor: '15000' }),
    ]);

    // The database allows one calculated row per delivery and kind.
    await expect(
      prisma.courierPayAddition.create({
        data: {
          deliveryId: t.delivery.id,
          assignmentId: rows[0]!.assignmentId,
          courierId: t.courier.userId,
          marketId: rows[0]!.marketId,
          currency: 'YER',
          kind: 'WAITING_TIME',
          amountMinor: 1n,
          ruleId: rows[0]!.ruleId,
          ruleVersion: 1,
        },
      }),
    ).rejects.toThrow(/calculated_key/);
  });

  it('a short wait, or no rate in force, adds nothing', async () => {
    // Within the grace period.
    const a = await assigned();
    await addRule({
      scope: 'MARKET',
      scopeId: a.geo.marketId,
      fixture: true,
      kind: 'WAITING_TIME',
      perMinuteMinor: '1000',
      graceMinutes: 10,
    }).expect(201);
    await act(a.courier.auth, a.delivery.id, 'arrived').expect(200);
    await arrivedMinutesAgo(a.delivery.id, 8);
    await act(a.courier.auth, a.delivery.id, 'picked-up').expect(200);
    expect(await additionsOf(a.delivery.id)).toHaveLength(0);

    // A long wait with no rate for the market.
    const b = await assigned();
    await act(b.courier.auth, b.delivery.id, 'arrived').expect(200);
    await arrivedMinutesAgo(b.delivery.id, 60);
    await act(b.courier.auth, b.delivery.id, 'picked-up').expect(200);
    expect(await additionsOf(b.delivery.id)).toHaveLength(0);
  });

  it('a failure that is not the courier’s fault earns the failure and the return trip', async () => {
    const t = await assigned();
    const scope = { scope: 'MARKET', scopeId: t.geo.marketId, fixture: true };
    await addRule({ ...scope, kind: 'FAILED_DELIVERY', fixedMinor: '3000' }).expect(201);
    await addRule({ ...scope, kind: 'RETURN_TRIP', fixedMinor: '2000' }).expect(201);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.delivery.id, step).expect(200);
    }
    await act(t.courier.auth, t.delivery.id, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    // Nothing is earned until support resolves it.
    expect(await additionsOf(t.delivery.id)).toHaveLength(0);
    await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'RETURNED_TO_STORE',
        responsibleParty: 'CUSTOMER',
        note: 'Customer gave a wrong address',
      })
      .expect(200);
    const rows = await additionsOf(t.delivery.id);
    expect(rows.map((r) => [r.kind, r.amountMinor, r.status])).toEqual([
      ['FAILED_DELIVERY', 3000n, 'APPROVED'],
      ['RETURN_TRIP', 2000n, 'APPROVED'],
    ]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.pay_addition_recorded', resourceId: rows[0]!.id },
      }),
    ).toBe(1);
  });

  it('a courier at fault earns no failure or return pay', async () => {
    const t = await assigned();
    const scope = { scope: 'MARKET', scopeId: t.geo.marketId, fixture: true };
    await addRule({ ...scope, kind: 'FAILED_DELIVERY', fixedMinor: '3000' }).expect(201);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.delivery.id, step).expect(200);
    }
    await act(t.courier.auth, t.delivery.id, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'DISPOSED',
        responsibleParty: 'COURIER',
        note: 'Courier took a wrong turn',
      })
      .expect(200);
    expect(await additionsOf(t.delivery.id)).toHaveLength(0);
  });

  it('manual bonus: one person proposes, a different one decides; only approved pay shows', async () => {
    const t = await assigned();
    const propose = (auth: Auth, body: object = {}) =>
      http()
        .post(`/api/v1/admin/deliveries/${t.delivery.id}/courier-pay-additions`)
        .set(auth)
        .send({
          marketId: t.geo.marketId,
          kind: 'BONUS',
          amountMinor: '7000',
          reason: 'Delivered in heavy rain',
          ...body,
        });
    const decide = (auth: Auth, id: string, step: 'approve' | 'reject') =>
      http().post(`/api/v1/admin/courier-pay-additions/${id}/${step}`).set(auth).send({});

    await propose(support).expect(403);
    await propose(ops).expect(403);
    await propose(finance, { amountMinor: '0' }).expect(400);
    await propose(finance, { kind: 'WAITING_TIME' }).expect(400);
    await propose(finance, { reason: 'x' }).expect(400);
    const other = await propose(finance, { marketId: randomUUID() });
    expect([other.status, other.body.error.code]).toEqual([422, 'DELIVERY_MARKET_MISMATCH']);

    const first = (await propose(finance).expect(201)).body.data;
    expect(first).toMatchObject({ status: 'PROPOSED', kind: 'BONUS', amountMinor: '7000' });
    const own = await decide(finance, first.id, 'approve');
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    await decide(support, first.id, 'approve').expect(403);

    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const earnings = () =>
      http().get(`/api/v1/courier/earnings?since=${since}`).set(t.courier.auth).expect(200);
    // Proposed pay is not the courier's yet.
    expect((await earnings()).body.data.additionsMinor).toBe('0');

    const race = await Promise.all([
      decide(finance2, first.id, 'approve'),
      decide(finance2, first.id, 'approve'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect((await earnings()).body.data).toMatchObject({ additionsMinor: '7000' });
    const late = await decide(finance2, first.id, 'reject');
    expect([late.status, late.body.error.code]).toEqual([409, 'ADDITION_ALREADY_DECIDED']);

    const rejected = (await propose(finance, { amountMinor: '100' }).expect(201)).body.data;
    await decide(finance2, rejected.id, 'reject').expect(200);
    expect((await earnings()).body.data.additionsMinor).toBe('7000');

    const listed = await http()
      .get(`/api/v1/admin/courier-pay-additions?status=APPROVED&courierId=${t.courier.userId}`)
      .set(support)
      .expect(200);
    expect(listed.body.data.map((a: { id: string }) => a.id)).toEqual([first.id]);

    // A calculated row can't be "decided" through the API.
    const missing = await decide(finance2, randomUUID(), 'approve');
    expect(missing.status).toBe(404);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.pay_addition_approved', resourceId: first.id },
      }),
    ).toBe(1);
  });

  it('the database refuses self-approval, edits to a decision and deletion', async () => {
    const t = await assigned();
    const proposed = (
      await http()
        .post(`/api/v1/admin/deliveries/${t.delivery.id}/courier-pay-additions`)
        .set(finance)
        .send({
          marketId: t.geo.marketId,
          kind: 'ADJUSTMENT',
          amountMinor: '900',
          reason: 'Fuel top-up agreed by phone',
        })
        .expect(201)
    ).body.data;
    const row = await prisma.courierPayAddition.findUniqueOrThrow({ where: { id: proposed.id } });
    await expect(
      prisma.courierPayAddition.update({
        where: { id: row.id },
        data: { status: 'APPROVED', decidedBy: row.proposedBy, decidedAt: new Date() },
      }),
    ).rejects.toThrow(/source_check/);
    await expect(
      prisma.courierPayAddition.update({
        where: { id: row.id },
        data: { amountMinor: 1_000_000n },
      }),
    ).rejects.toThrow(/cannot change/);
    await expect(prisma.courierPayAddition.delete({ where: { id: row.id } })).rejects.toThrow();
    await http()
      .post(`/api/v1/admin/courier-pay-additions/${row.id}/approve`)
      .set(finance2)
      .send({})
      .expect(200);
    await expect(
      prisma.courierPayAddition.update({ where: { id: row.id }, data: { decisionNote: 'later' } }),
    ).rejects.toThrow(/final/);
  });
});
