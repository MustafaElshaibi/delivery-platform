import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import pg from 'pg';
import { AccrualBackfillService } from '../../src/modules/delivery/application/accrual-backfill.service.js';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, PASSWORD } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-012 (D-011): waiting-time, failed-delivery and return-trip pay from Finance-entered
 * rates, plus manual bonuses decided by a second person; shown in the courier's
 * earnings; the rates shown with the offer and fixed at acceptance; rates for one courier with a
 * second person; against real PostgreSQL.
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

  type Priced = Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  type Courier = Awaited<ReturnType<ReturnType<typeof marketplace>['courier']>>;

  /**
   * Own market and shop, one online courier, an accepted order, the courier assigned and ready.
   * `rates` runs before the offer is made: rates are fixed with the offer the courier sees.
   */
  async function assigned(rates?: (priced: Priced, courier: Courier) => Promise<unknown>) {
    const { priced, courier, offer, placed, delivery } = await offered(rates);
    await accept(courier, offer.id);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    return { ...priced, ...placed, courier, delivery };
  }

  const accept = (courier: Courier, offerId: string) =>
    http()
      .post(`/api/v1/courier/offers/${offerId}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);

  /** The same, stopping at the pending offer. */
  async function offered(rates?: (priced: Priced, courier: Courier) => Promise<unknown>) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await rates?.(priced, courier);
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    return { priced, placed, courier, delivery, offer };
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
    const t = await assigned((priced) =>
      addRule({
        scope: 'MARKET',
        scopeId: priced.geo.marketId,
        fixture: true,
        kind: 'WAITING_TIME',
        perMinuteMinor: '1000',
        graceMinutes: 10,
        capMinor: '20000',
      }).expect(201),
    );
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
    const a = await assigned((priced) =>
      addRule({
        scope: 'MARKET',
        scopeId: priced.geo.marketId,
        fixture: true,
        kind: 'WAITING_TIME',
        perMinuteMinor: '1000',
        graceMinutes: 10,
      }).expect(201),
    );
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
    const t = await assigned(async (priced) => {
      const scope = { scope: 'MARKET', scopeId: priced.geo.marketId, fixture: true };
      await addRule({ ...scope, kind: 'FAILED_DELIVERY', fixedMinor: '3000' }).expect(201);
      await addRule({ ...scope, kind: 'RETURN_TRIP', fixedMinor: '2000' }).expect(201);
    });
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
    const t = await assigned((priced) =>
      addRule({
        scope: 'MARKET',
        scopeId: priced.geo.marketId,
        fixture: true,
        kind: 'FAILED_DELIVERY',
        fixedMinor: '3000',
      }).expect(201),
    );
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

  /** A test-only owner connection: rewrites history the application itself may never change. */
  async function asOwner(run: (client: pg.Client) => Promise<unknown>) {
    const url = new URL(process.env.MIGRATION_DATABASE_URL!);
    url.search = '';
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    try {
      await run(client);
    } finally {
      await client.end();
    }
  }

  const marketRate = (marketId: string, kind: string, amounts: object) =>
    addRule({ scope: 'MARKET', scopeId: marketId, fixture: true, kind, ...amounts }).expect(201);
  const waitingRate = (marketId: string, perMinuteMinor: string) =>
    marketRate(marketId, 'WAITING_TIME', { perMinuteMinor, graceMinutes: 10 });
  const courierRate = (courierId: string, perMinuteMinor: string, auth: Auth = finance) =>
    addRule(
      {
        scope: 'COURIER',
        scopeId: courierId,
        fixture: true,
        kind: 'WAITING_TIME',
        perMinuteMinor,
        graceMinutes: 10,
        reason: 'Long waits at the far branch',
      },
      auth,
    );
  const decideRate = (auth: Auth, id: string, step: 'approve' | 'reject' | 'retire') =>
    http().post(`/api/v1/admin/courier-addition-rules/${id}/${step}`).set(auth).send({});
  const currentOffer = async (courier: Courier) =>
    (await http().get('/api/v1/courier/offers/current').set(courier.auth).expect(200)).body.data;
  async function waitThenPickUp(courier: Courier, deliveryId: string, minutes: number) {
    await act(courier.auth, deliveryId, 'arrived').expect(200);
    await arrivedMinutesAgo(deliveryId, minutes);
    await act(courier.auth, deliveryId, 'picked-up').expect(200);
  }

  it('the offer shows the rates, and they are the ones paid after a later change', async () => {
    let ruleIds: string[] = [];
    const t = await offered(async (priced) => {
      const waiting = await waitingRate(priced.geo.marketId, '1000');
      await marketRate(priced.geo.marketId, 'FAILED_DELIVERY', { fixedMinor: '3000' });
      ruleIds = [waiting.body.data.id];
    });
    expect((await currentOffer(t.courier)).additions).toEqual({
      waiting: { perMinuteMinor: '1000', graceMinutes: 10, capMinor: null },
      failedDeliveryMinor: '3000',
      returnTripMinor: null,
    });
    // Replaced by a lower version and retired while the offer is open: nothing changes for it.
    await waitingRate(t.priced.geo.marketId, '10');
    await http()
      .post(`/api/v1/admin/courier-addition-rules/${ruleIds[0]}/retire`)
      .set(finance)
      .expect(200);
    await accept(t.courier, t.offer.id);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    expect(assignment.waitingRuleId).toBe(ruleIds[0]);
    expect(assignment.returnTripRuleId).toBeNull();
    // A rate added after acceptance for a kind the courier was not shown adds nothing.
    await marketRate(t.priced.geo.marketId, 'RETURN_TRIP', { fixedMinor: '2000' });
    await orders.merchant(t.priced.shop.owner, t.placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.priced.shop.owner, t.placed.orderId, 'ready').expect(200);
    await waitThenPickUp(t.courier, t.delivery.id, 25);
    expect((await additionsOf(t.delivery.id)).map((r) => r.amountMinor)).toEqual([15000n]);
    await act(t.courier.auth, t.delivery.id, 'departed').expect(200);
    await act(t.courier.auth, t.delivery.id, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.delivery.id },
    });
    await http()
      .post(`/api/v1/merchant/orders/${t.placed.orderId}/confirm-return`)
      .set(t.priced.shop.owner)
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
    expect((await additionsOf(t.delivery.id)).map((r) => [r.kind, r.amountMinor])).toEqual([
      ['WAITING_TIME', 15000n],
      ['FAILED_DELIVERY', 3000n],
    ]);

    // The snapshot itself can never change.
    await expect(
      prisma.deliveryAssignment.update({
        where: { id: assignment.id },
        data: { waitingRuleId: null },
      }),
    ).rejects.toThrow(/fixed once/);
  });

  it('an assignment from before the snapshot keeps the earlier rule, never a courier rate', async () => {
    const t = await assigned((priced) => waitingRate(priced.geo.marketId, '1000'));
    // As the migration leaves older rows: no terms taken.
    await asOwner(async (client) => {
      await client.query(
        'ALTER TABLE delivery_assignments DISABLE TRIGGER delivery_assignments_addition_terms',
      );
      try {
        await client.query(
          `UPDATE delivery_assignments SET addition_terms_at = NULL, waiting_rule_id = NULL
            WHERE delivery_id = $1::uuid`,
          [t.delivery.id],
        );
      } finally {
        await client.query(
          'ALTER TABLE delivery_assignments ENABLE TRIGGER delivery_assignments_addition_terms',
        );
      }
    });
    // The zone, city or market rate in force when the pay is earned, as before this change.
    await waitingRate(t.geo.marketId, '2000');
    const personal = (await courierRate(t.courier.userId, '1').expect(201)).body.data;
    await decideRate(finance2, personal.id, 'approve').expect(200);
    await waitThenPickUp(t.courier, t.delivery.id, 25);
    expect((await additionsOf(t.delivery.id)).map((r) => r.amountMinor)).toEqual([30000n]);
  });

  it('a courier rate needs a reason and a second person, and then beats the market', async () => {
    let ruleId = '';
    const t = await offered(async (priced, courier) => {
      await waitingRate(priced.geo.marketId, '1000');
      const personal = { scope: 'COURIER', scopeId: courier.userId, fixture: true };
      await addRule({ ...personal, kind: 'RETURN_TRIP', fixedMinor: '9' }).expect(400);
      await courierRate(courier.userId, '1500', ops).expect(403);
      await courierRate(courier.userId, '1500', courier.auth).expect(403);
      await courierRate(courier.userId, '1500', priced.shop.owner).expect(403);
      await courierRate(randomUUID(), '1500').expect(404);
      const proposed = (await courierRate(courier.userId, '1500').expect(201)).body.data;
      expect(proposed).toMatchObject({ status: 'PROPOSED', scope: 'COURIER', version: 1 });
      ruleId = proposed.id;
      const own = await decideRate(finance, ruleId, 'approve');
      expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
      await decideRate(support, ruleId, 'approve').expect(403);
      const ended = await http()
        .post(`/api/v1/admin/courier-addition-rules/${ruleId}/retire`)
        .set(finance);
      expect([ended.status, ended.body.error.code]).toEqual([409, 'ADDITION_RULE_NOT_APPROVED']);
      // The database refuses self-approval and any change of the values.
      await expect(
        prisma.courierAdditionRule.update({
          where: { id: ruleId },
          data: { status: 'APPROVED', decidedBy: proposed.proposedBy, decidedAt: new Date() },
        }),
      ).rejects.toThrow(/approval_check/);
      await expect(
        prisma.courierAdditionRule.update({ where: { id: ruleId }, data: { perMinuteMinor: 1n } }),
      ).rejects.toThrow(/immutable/);
    });
    // Offered while only proposed: the market rate.
    expect((await currentOffer(t.courier)).additions.waiting.perMinuteMinor).toBe('1000');

    const race = await Promise.all([
      decideRate(finance2, ruleId, 'approve'),
      decideRate(finance2, ruleId, 'approve'),
    ]);
    expect(race.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.addition_rule_approved', resourceId: ruleId },
      }),
    ).toBe(1);
    const approved = await prisma.courierAdditionRule.findUniqueOrThrow({ where: { id: ruleId } });
    expect(approved.validFrom.getTime()).toBeGreaterThan(approved.createdAt.getTime());

    // The open offer keeps what it showed.
    expect((await currentOffer(t.courier)).additions.waiting.perMinuteMinor).toBe('1000');

    // Another courier never gets or sees this courier's rate, not even by a direct insert.
    const other = await assigned((priced) => waitingRate(priced.geo.marketId, '700'));
    const theirs = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: other.delivery.id },
    });
    expect(theirs.waitingRuleId).not.toBe(ruleId);
    await expect(
      prisma.deliveryOffer.create({
        data: {
          deliveryId: other.delivery.id,
          courierId: other.courier.userId,
          distanceM: 1,
          expiresAt: new Date(Date.now() + 60_000),
          additionTermsAt: new Date(),
          waitingRuleId: ruleId,
        },
      }),
    ).rejects.toThrow(/do not apply/);
    // No courier scope on the per-delivery pay rules.
    await expect(
      prisma.courierPayoutRule.create({
        data: {
          marketId: t.priced.geo.marketId,
          scope: 'COURIER',
          scopeId: t.courier.userId,
          version: 1,
          strategy: 'FIXED',
          baseMinor: 1n,
        },
      }),
    ).rejects.toThrow(/no_courier_scope/);
  });

  it('an approved courier rate is offered to that courier over the market rate', async () => {
    const t = await offered(async (priced, courier) => {
      await waitingRate(priced.geo.marketId, '1000');
      const personal = (await courierRate(courier.userId, '1500').expect(201)).body.data;
      await decideRate(finance2, personal.id, 'approve').expect(200);
    });
    expect((await currentOffer(t.courier)).additions.waiting.perMinuteMinor).toBe('1500');
  });

  /** The courier's own account, given the Finance role and signed in to the console. */
  async function alsoFinance(userId: string): Promise<Auth> {
    const email = `finance-courier-${randomUUID()}@example.test`;
    await prisma.user.update({
      where: { id: userId },
      data: {
        email,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        roles: { create: [{ role: 'FINANCE' }] },
      },
    });
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set(auth)
      .send({ code: totp.generate() })
      .expect(200);
    return auth;
  }
  const refusedAsOwn = (res: { status: number; body: { error?: { code: string } } }) =>
    expect([res.status, res.body.error?.code]).toEqual([403, 'OWN_PAY_FORBIDDEN']);

  it('nobody proposes, decides or ends their own courier rate, addition or reversal', async () => {
    const t = await assigned();
    const self = await alsoFinance(t.courier.userId);

    refusedAsOwn(await courierRate(t.courier.userId, '1500', self));
    const rate = (await courierRate(t.courier.userId, '1500').expect(201)).body.data;
    refusedAsOwn(await decideRate(self, rate.id, 'approve'));
    refusedAsOwn(await decideRate(self, rate.id, 'reject'));
    await decideRate(finance2, rate.id, 'approve').expect(200);
    refusedAsOwn(await decideRate(self, rate.id, 'retire'));

    const propose = (auth: Auth) =>
      http()
        .post(`/api/v1/admin/deliveries/${t.delivery.id}/courier-pay-additions`)
        .set(auth)
        .send({
          marketId: t.geo.marketId,
          kind: 'BONUS',
          amountMinor: '700',
          reason: 'Heavy rain',
        });
    const decide = (auth: Auth, id: string, step: string) =>
      http().post(`/api/v1/admin/courier-pay-additions/${id}/${step}`).set(auth).send({});
    refusedAsOwn(await propose(self));
    const bonus = (await propose(finance).expect(201)).body.data;
    refusedAsOwn(await decide(self, bonus.id, 'approve'));
    refusedAsOwn(await decide(self, bonus.id, 'reject'));

    const row = await unpostedAddition(t.delivery.id, t.geo.marketId, 4000n);
    refusedAsOwn(await reverse(self, row.id));
    const { reversal } = (await reverse(finance, row.id).expect(201)).body.data;
    refusedAsOwn(await decideReversal(self, reversal.id, 'approve'));
    refusedAsOwn(await decideReversal(self, reversal.id, 'reject'));
  });

  it('an older courier rate cannot be approved over a newer approved one', async () => {
    const t = await assigned();
    const next = async (amount: string) =>
      (await courierRate(t.courier.userId, amount).expect(201)).body.data.id as string;
    const first = await next('1100');
    const second = await next('1200');
    await decideRate(finance2, second, 'approve').expect(200);
    const late = await decideRate(finance2, first, 'approve');
    expect([late.status, late.body.error.code]).toEqual([409, 'ADDITION_RULE_SUPERSEDED']);
    await decideRate(finance2, first, 'reject').expect(200);

    // Approved at the same moment: whichever goes first, the newer version is the one in force.
    const third = await next('1300');
    const fourth = await next('1400');
    const [older, newer] = await Promise.all([
      decideRate(finance2, third, 'approve'),
      decideRate(finance2, fourth, 'approve'),
    ]);
    expect(newer.status).toBe(200);
    expect([200, 409]).toContain(older.status);

    // Once the newer one has ended, the older one may be approved.
    const fifth = await next('1500');
    const sixth = await next('1600');
    await decideRate(finance2, sixth, 'approve').expect(200);
    await http()
      .post(`/api/v1/admin/courier-addition-rules/${sixth}/retire`)
      .set(finance)
      .expect(200);
    await decideRate(finance2, fifth, 'approve').expect(200);
  });

  it('an offer with no rate shows none', async () => {
    const t = await offered();
    expect((await currentOffer(t.courier)).additions).toBeNull();
  });

  /**
   * An approved addition from before postings existed (D-040): the only kind that is not in the
   * books. Written directly, as the earlier code left it.
   */
  async function unpostedAddition(deliveryId: string, marketId: string, amountMinor: bigint) {
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({ where: { deliveryId } });
    return prisma.courierPayAddition.create({
      data: {
        deliveryId,
        assignmentId: assignment.id,
        courierId: assignment.courierId,
        marketId,
        currency: 'YER',
        kind: 'BONUS',
        amountMinor,
        reason: 'Recorded before postings',
        status: 'APPROVED',
        proposedBy: randomUUID(),
        decidedBy: randomUUID(),
        decidedAt: new Date(),
      },
    });
  }
  const reverse = (auth: Auth, id: string) =>
    http()
      .post(`/api/v1/admin/courier-pay-additions/${id}/reversals`)
      .set(auth)
      .send({ reason: 'Recorded for the wrong delivery' });
  const decideReversal = (auth: Auth, id: string, step: 'approve' | 'reject') =>
    http().post(`/api/v1/admin/courier-pay-addition-reversals/${id}/${step}`).set(auth).send({});

  it('reverses a whole unposted addition once, with a second person, editing nothing', async () => {
    const t = await assigned();
    const row = await unpostedAddition(t.delivery.id, t.geo.marketId, 4000n);
    for (const auth of [support, ops, t.courier.auth, t.shop.owner]) {
      await reverse(auth, row.id).expect(403);
    }
    await reverse(finance, randomUUID()).expect(404);

    // Two proposals at once: one.
    const race = await Promise.all([reverse(finance, row.id), reverse(finance2, row.id)]);
    expect(race.map((r) => r.status).sort()).toEqual([201, 409]);
    const proposed = race.find((r) => r.status === 201)!.body.data;
    const proposer = proposed.reversal.proposedBy;
    const [first, second] = race[0]!.status === 201 ? [finance, finance2] : [finance2, finance];
    const own = await decideReversal(first, proposed.reversal.id, 'approve');
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    await expect(
      prisma.courierPayAdditionReversal.update({
        where: { id: proposed.reversal.id },
        data: { status: 'APPROVED', decidedBy: proposer, decidedAt: new Date() },
      }),
    ).rejects.toThrow(/decision_check/);

    const since = new Date(Date.now() - 60 * 60_000).toISOString();
    const earnings = async () =>
      (await http().get(`/api/v1/courier/earnings?since=${since}`).set(t.courier.auth).expect(200))
        .body.data;
    // Proposed: still owed.
    expect((await earnings()).additionsMinor).toBe('4000');

    const approvals = await Promise.all([
      decideReversal(second, proposed.reversal.id, 'approve'),
      decideReversal(second, proposed.reversal.id, 'approve'),
    ]);
    expect(approvals.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(await earnings()).toMatchObject({
      additionsMinor: '0',
      additions: [expect.objectContaining({ amountMinor: '4000', reversed: true })],
    });
    expect(await prisma.courierPayAddition.findUniqueOrThrow({ where: { id: row.id } })).toEqual(
      row,
    );
    const again = await reverse(finance, row.id);
    expect([again.status, again.body.error.code]).toEqual([409, 'ADDITION_REVERSAL_EXISTS']);
    // The database also allows one, of the whole amount only, and never deletes it.
    const copy = {
      additionId: row.id,
      courierId: row.courierId,
      marketId: row.marketId,
      currency: row.currency,
      amountMinor: row.amountMinor,
      reason: 'Once more',
      proposedBy: randomUUID(),
    };
    await expect(prisma.courierPayAdditionReversal.create({ data: copy })).rejects.toThrow(
      /one_key|Unique constraint/,
    );
    await expect(
      prisma.courierPayAdditionReversal.create({ data: { ...copy, amountMinor: 1n } }),
    ).rejects.toThrow(/whole of one approved/);
    await expect(
      prisma.courierPayAdditionReversal.delete({ where: { id: proposed.reversal.id } }),
    ).rejects.toThrow();
    // A reversed addition is never back-posted.
    await app
      .get(AccrualBackfillService)
      .run({ dryRun: false, market: t.geo.marketId, environment: 'test' });
    expect(
      await prisma.ledgerTransaction.count({
        where: { sourceType: 'courier_pay_addition', sourceId: row.id },
      }),
    ).toBe(0);
  });

  it('refuses to reverse an addition that is in the books, or that was back-posted since', async () => {
    const t = await assigned();
    const bonus = (
      await http()
        .post(`/api/v1/admin/deliveries/${t.delivery.id}/courier-pay-additions`)
        .set(finance)
        .send({
          marketId: t.geo.marketId,
          kind: 'BONUS',
          amountMinor: '700',
          reason: 'Heavy rain',
        })
        .expect(201)
    ).body.data;
    const early = await reverse(finance, bonus.id);
    expect([early.status, early.body.error.code]).toEqual([409, 'ADDITION_NOT_APPROVED']);
    const approved = await http()
      .post(`/api/v1/admin/courier-pay-additions/${bonus.id}/approve`)
      .set(finance2)
      .send({})
      .expect(200);
    expect(approved.body.data).toMatchObject({ reversible: false, reversal: null });
    const posted = await reverse(finance, bonus.id);
    expect([posted.status, posted.body.error.code]).toEqual([409, 'ADDITION_ALREADY_POSTED']);

    const old = await unpostedAddition(t.delivery.id, t.geo.marketId, 900n);
    const proposed = (await reverse(finance, old.id).expect(201)).body.data;
    await app
      .get(AccrualBackfillService)
      .run({ dryRun: false, market: t.geo.marketId, environment: 'test' });
    const late = await decideReversal(finance2, proposed.reversal.id, 'approve');
    expect([late.status, late.body.error.code]).toEqual([409, 'ADDITION_ALREADY_POSTED']);
    await decideReversal(finance2, proposed.reversal.id, 'reject').expect(200);
  });
});
