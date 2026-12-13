import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderRevisions } from '../../src/modules/ordering/application/order-revisions.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-REQ-003 follow-ups: the lifecycle invariants of order-lifecycle.md that had no test (races,
 * reservation release on D-015 cancels, terminal states and late events).
 */
describe('Order lifecycle invariants (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let lifecycle: OrderLifecycle;
  let revisions: OrderRevisions;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };
  let restaurant: { storeId: string; owner: Auth };
  let dishId: string;
  let grocery: { storeId: string; owner: Auth };
  let milkId: string;
  let stockId: string;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const sleepUntil = (t: number) => new Promise((r) => setTimeout(r, Math.max(0, t - Date.now())));

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    lifecycle = app.get(OrderLifecycle);
    revisions = app.get(OrderRevisions);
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
    restaurant = priced.shop;
    dishId = priced.productId;

    grocery = await world.merchantWithStore(ops, priced.geo, { kind: 'GROCERY' });
    const category = await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/categories`)
      .set(grocery.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    milkId = (
      await http()
        .post(`/api/v1/merchant/stores/${grocery.storeId}/products`)
        .set(grocery.owner)
        .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
        .expect(201)
    ).body.data.id as string;
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    stockId = stock.body.data.find((r: { productId: string }) => r.productId === milkId)
      .itemId as string;
    await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/inventory/${stockId}/adjust`)
      .set(grocery.owner)
      .send({ onHand: 100, reason: 'Delivery received' })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  const dish = () => orders.placeOrder(restaurant, dishId);
  const cancel = (customer: { auth: Auth }, orderId: string) =>
    http()
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set(customer.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' });

  async function snapshot(orderId: string) {
    const o = await prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { payments: true, history: true },
    });
    return {
      status: o.status,
      version: o.version,
      reason: o.closedReason,
      payment: o.payments[0]?.status,
      transitions: o.history.length,
      events: await prisma.outboxMessage.count({ where: { aggregateId: orderId } }),
    };
  }

  /** Owner role with triggers off: reaches states and past deadlines the runtime role cannot. */
  async function force(sql: string, params: unknown[]) {
    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(sql, params);
      await db.query('COMMIT');
    } finally {
      await db.end();
    }
  }

  const passAcceptanceDeadline = (orderId: string) =>
    prisma.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${orderId}::uuid`;

  // ── Races ──────────────────────────────────────────────────────────────────

  it('a courier accept racing the offer TTL: the offer is accepted or expired, never both', async () => {
    const north = { lat: CRATER.lat + 0.003, lng: CRATER.lng };
    const outcomes = new Set<string>();
    // The accept lands from 400 ms before to 250 ms after the TTL; the expiry job fires just
    // after it, as the delayed job does.
    for (const offsetMs of [-400, -150, -20, 0, 20, 250]) {
      const courier = await world.courier(ops, geo.cityId, { online: true, location: north });
      const { orderId } = await dish();
      await orders.merchant(restaurant.owner, orderId, 'accept').expect(200);
      const { id: deliveryId } = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
      expect(await dispatch.startDue(deliveryId)).toBe(true);
      const offer = await prisma.deliveryOffer.findFirstOrThrow({
        where: { deliveryId, status: 'PENDING' },
      });
      expect(offer.courierId).toBe(courier.userId);
      const [row] = await prisma.$queryRaw<{ expiresAt: Date }[]>`
        UPDATE delivery_offers SET expires_at = now() + interval '800 milliseconds'
         WHERE id = ${offer.id}::uuid RETURNING expires_at AS "expiresAt"`;
      const expiresAt = row!.expiresAt.getTime();
      const [accept, expiredByJob] = await Promise.all([
        sleepUntil(expiresAt + offsetMs).then(() =>
          http()
            .post(`/api/v1/courier/offers/${offer.id}/accept`)
            .set(courier.auth)
            .set('Idempotency-Key', key())
            .send({}),
        ),
        sleepUntil(expiresAt + 2).then(() => dispatch.expireOffer(offer.id)),
      ]);
      // The sweeper is the safety net if the job ran a hair early on the database clock.
      if (!expiredByJob && accept.status !== 200) await dispatch.expireOffer(offer.id);

      const settled = await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } });
      const delivery = await prisma.delivery.findUniqueOrThrow({ where: { id: deliveryId } });
      const assignments = await prisma.deliveryAssignment.count({ where: { deliveryId } });
      outcomes.add(settled.status);
      if (settled.status === 'ACCEPTED') {
        expect([accept.status, expiredByJob]).toEqual([200, false]);
        expect([delivery.status, assignments]).toEqual(['ASSIGNED', 1]);
      } else {
        expect(settled.status).toBe('EXPIRED');
        expect([accept.status, accept.body.error.code]).toEqual([409, 'OFFER_NOT_AVAILABLE']);
        expect([delivery.status, assignments]).toEqual(['SEARCHING', 0]);
        // The courier may be offered the same delivery again; decline so the next round is clean.
        const again = await prisma.deliveryOffer.findFirst({
          where: { courierId: courier.userId, status: 'PENDING' },
        });
        if (again) {
          await http()
            .post(`/api/v1/courier/offers/${again.id}/decline`)
            .set(courier.auth)
            .expect(200);
        }
      }
      await http()
        .put('/api/v1/courier/me/availability')
        .set(courier.auth)
        .send({ available: false })
        .expect(200);
    }
    expect(outcomes).toEqual(new Set(['ACCEPTED', 'EXPIRED']));
  }, 60_000);

  it('a customer cancel racing a merchant accept: exactly one wins and the effects match it', async () => {
    for (let round = 0; round < 6; round += 1) {
      const before = (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockId } }))
        .reserved;
      const { customer, orderId } = await orders.placeOrder(grocery, milkId, {
        missingItemsPolicy: 'CANCEL_ORDER',
      });
      const [accept, cancelled] = await Promise.all([
        orders.merchant(grocery.owner, orderId, 'accept', { expectedStatus: 'PLACED' }),
        cancel(customer, orderId),
      ]);
      expect([accept.status, cancelled.status].sort()).toEqual([200, 409]);
      const s = await snapshot(orderId);
      const reservation = await prisma.inventoryReservation.findFirstOrThrow({
        where: { orderId },
      });
      const reserved = (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockId } }))
        .reserved;
      const deliveries = await prisma.delivery.count({ where: { orderId } });
      expect(s.transitions).toBe(2);
      if (accept.status === 200) {
        expect([s.status, s.payment, reservation.status, deliveries]).toEqual([
          'ACCEPTED',
          'EXPECTED',
          'ACTIVE',
          1,
        ]);
        expect(reserved).toBe(before + 1);
      } else {
        expect([s.status, s.payment, reservation.status, deliveries]).toEqual([
          'CANCELLED',
          'VOIDED',
          'RELEASED',
          0,
        ]);
        expect(reserved).toBe(before);
      }
    }
  });

  // ── Reservations released on D-015 cancellations ───────────────────────────

  async function configureAmendments() {
    const path = `/api/v1/admin/policies/ordering.amendments/scopes/MARKET?subjectId=${geo.marketId}`;
    const view = await http().get(path).set(ops).expect(200);
    await http()
      .put(path)
      .set(ops)
      .send({
        value: { responseSeconds: 120, onExpiry: 'CANCEL' },
        reason: 'Lifecycle invariant test',
        expectedRevision: view.body.data.revision,
      })
      .expect(200);
  }

  const reservedNow = async () =>
    (await prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockId } })).reserved;

  /** Places a grocery order and reports `unavailable` of its `quantity` units missing. */
  async function reportMissing(
    policy: 'REMOVE_AND_CONTINUE' | 'ASK_ME',
    quantity: number,
    unavailable: number,
  ) {
    const baseline = await reservedNow();
    const placed = await orders.placeOrder(grocery, milkId, {
      quantity,
      missingItemsPolicy: policy,
    });
    const { id: orderItemId } = await prisma.orderItem.findFirstOrThrow({
      where: { orderId: placed.orderId },
    });
    expect(await reservedNow()).toBe(baseline + quantity);
    await orders
      .merchant(grocery.owner, placed.orderId, 'unavailable-items', {
        expectedStatus: 'PLACED',
        items: [{ orderItemId, unavailableQuantity: unavailable }],
      })
      .expect(200);
    return { ...placed, baseline };
  }

  async function expectReleased(orderId: string, reason: string, baseline: number) {
    expect(await snapshot(orderId)).toMatchObject({
      status: 'CANCELLED',
      reason,
      payment: 'VOIDED',
    });
    const reservations = await prisma.inventoryReservation.findMany({ where: { orderId } });
    expect(reservations.map((r) => r.status)).toEqual(['RELEASED']);
    const movements = await prisma.inventoryMovement.findMany({ where: { orderId } });
    expect(movements.reduce((sum, m) => sum + m.reservedDelta, 0)).toBe(0);
    expect(movements.every((m) => m.onHandDelta === 0)).toBe(true);
    expect(await reservedNow()).toBe(baseline);
  }

  it('releases reservations when the remainder misses the minimum order (D-015)', async () => {
    await prisma.store.update({
      where: { id: grocery.storeId },
      data: { minimumOrderMinor: 100_000n },
    });
    try {
      const o = await reportMissing('REMOVE_AND_CONTINUE', 2, 1);
      await expectReleased(o.orderId, 'UNAVAILABLE_MINIMUM_NOT_MET', o.baseline);
    } finally {
      await prisma.store.update({
        where: { id: grocery.storeId },
        data: { minimumOrderMinor: null },
      });
    }
  });

  it('releases reservations when nothing remains (D-015)', async () => {
    const o = await reportMissing('REMOVE_AND_CONTINUE', 2, 2);
    await expectReleased(o.orderId, 'UNAVAILABLE_NOTHING_REMAINS', o.baseline);
  });

  const respond = (customer: { auth: Auth }, orderId: string, decision: 'approve' | 'decline') =>
    http()
      .post(`/api/v1/orders/${orderId}/amendment/${decision}`)
      .set(customer.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' });

  it('releases reservations when the customer declines the amendment', async () => {
    await configureAmendments();
    const o = await reportMissing('ASK_ME', 2, 1);
    await respond(o.customer, o.orderId, 'decline').expect(200);
    await expectReleased(o.orderId, 'AMENDMENT_DECLINED', o.baseline);
  });

  it('releases reservations on amendment timeout; a late response is a 409 either side of the job', async () => {
    await configureAmendments();
    const o = await reportMissing('ASK_ME', 2, 1);
    const amendment = await prisma.orderAmendment.findFirstOrThrow({
      where: { orderId: o.orderId },
    });
    await force(
      "UPDATE order_amendments SET deadline_at = now() - interval '1 second' WHERE id = $1",
      [amendment.id],
    );
    const pending = await snapshot(o.orderId);
    // Deadline passed, job not run yet: the response is already too late.
    const early = await respond(o.customer, o.orderId, 'approve');
    expect([early.status, early.body.error.code]).toEqual([409, 'AMENDMENT_DEADLINE_PASSED']);
    expect(await snapshot(o.orderId)).toEqual(pending);

    expect(await revisions.expireOne(amendment.id)).toBe(true);
    await expectReleased(o.orderId, 'AMENDMENT_RESPONSE_TIMEOUT', o.baseline);

    const closed = await snapshot(o.orderId);
    for (const decision of ['approve', 'decline'] as const) {
      const late = await respond(o.customer, o.orderId, decision);
      expect([late.status, late.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    }
    expect(await revisions.expireOne(amendment.id)).toBe(false);
    expect(await snapshot(o.orderId)).toEqual(closed);
  });

  // ── Terminal states and late events ────────────────────────────────────────

  it('orders_guard rejects every edge out of a terminal state under the runtime role', async () => {
    const statuses = [
      'AWAITING_PAYMENT',
      'PLACED',
      'ACCEPTED',
      'PREPARING',
      'READY',
      'COMPLETED',
      'REJECTED',
      'EXPIRED',
      'CANCELLED',
      'FULFILLMENT_FAILED',
    ];
    const [role] = await prisma.$queryRaw<{ name: string }[]>`SELECT current_user AS name`;
    expect(role!.name).toBe(new URL(process.env.DATABASE_URL!).username);
    expect(role!.name).not.toBe(new URL(process.env.MIGRATION_DATABASE_URL!).username);

    const { orderId } = await dish();
    for (const from of statuses.slice(5)) {
      await force(
        `UPDATE orders SET status = $2::"OrderStatus", closed_reason = 'TEST', closed_at = now() WHERE id = $1`,
        [orderId, from],
      );
      for (const to of statuses.filter((s) => s !== from)) {
        await expect(
          prisma.$executeRawUnsafe(
            `UPDATE orders SET status = '${to}', version = version + 1 WHERE id = '${orderId}'::uuid`,
          ),
        ).rejects.toThrow(`order transition ${from} -> ${to} is not allowed`);
      }
      expect((await snapshot(orderId)).status).toBe(from);
    }
    // Leave no impossible combination behind for later suites (closed order, cash expected).
    await force("UPDATE payments SET status = 'VOIDED' WHERE order_id = $1", [orderId]);
  });

  it('a late expiry job leaves accepted and cancelled orders alone', async () => {
    const accepted = await dish();
    await orders.merchant(restaurant.owner, accepted.orderId, 'accept').expect(200);
    const cancelled = await dish();
    await cancel(cancelled.customer, cancelled.orderId).expect(200);
    for (const { orderId } of [accepted, cancelled]) {
      // The deadline is in the past, so only the order's state can stop the job.
      await passAcceptanceDeadline(orderId);
      const before = await snapshot(orderId);
      expect(await lifecycle.expireOne(orderId)).toBe(false);
      await lifecycle.expireDue();
      expect(await snapshot(orderId)).toEqual(before);
    }
  });

  it('a late amendment response on an expired order is a 409 and changes nothing', async () => {
    await configureAmendments();
    const o = await reportMissing('ASK_ME', 2, 1);
    await passAcceptanceDeadline(o.orderId);
    expect(await lifecycle.expireOne(o.orderId)).toBe(true);
    const closed = await snapshot(o.orderId);
    for (const decision of ['approve', 'decline'] as const) {
      const late = await respond(o.customer, o.orderId, decision);
      expect([late.status, late.body.error.code]).toEqual([409, 'ORDER_STATE_CONFLICT']);
    }
    expect(await snapshot(o.orderId)).toEqual(closed);
    expect(await reservedNow()).toBe(o.baseline);
  });
});
