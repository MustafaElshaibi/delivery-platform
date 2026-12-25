import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-009 (D-025, ADR-0018): the delivery confirmation PIN against real PostgreSQL. The
 * code is shown only to the customer, stored only as an HMAC, counted per wrong attempt (also when
 * the request fails), bound to the current assignment, and never a way around the cash check.
 */
describe('Delivery confirmation PIN (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const CASH = '170000'; // what every test order costs

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);
  const pinOf = (auth: Auth, orderId: string) =>
    http().get(`/api/v1/orders/${orderId}/delivery-pin`).set(auth);
  const issue = (auth: Auth, orderId: string) =>
    http().post(`/api/v1/orders/${orderId}/delivery-pin`).set(auth).send({});
  const errorOf = (res: { status: number; body: { error?: { code: string } } }) => [
    res.status,
    res.body.error?.code,
  ];
  const wrongPin = (pin: string) => String((Number(pin) + 1) % 1_000_000).padStart(6, '0');

  /**
   * Own market (so policies set here touch no other test), one order accepted and a courier who
   * accepted the offer. `threshold` is the market's PIN threshold for cash (null = rule off).
   */
  async function assigned(
    opts: {
      threshold?: string | null;
      maxAttempts?: number;
      maxIssues?: number;
      risk?: Record<string, unknown>;
      customer?: Awaited<ReturnType<typeof world.customer>>;
      secondCourier?: boolean;
    } = {},
  ) {
    const priced = await orders.pricedShop(ops);
    const { geo } = priced;
    if (opts.threshold !== null) {
      await orders.setPolicy(ops, 'delivery.pin_cash_threshold', 'MARKET', geo.marketId, {
        atOrAbove: { amountMinor: opts.threshold ?? '100000', currency: 'YER' },
      });
    }
    if (opts.maxAttempts || opts.maxIssues) {
      await orders.setPolicy(ops, 'delivery.pin', 'MARKET', geo.marketId, {
        maxAttempts: opts.maxAttempts ?? 5,
        validityMinutes: 60,
        maxIssues: opts.maxIssues ?? 3,
      });
    }
    if (opts.risk) {
      await orders.setPolicy(ops, 'delivery.pin_risk', 'MARKET', geo.marketId, {
        allCashOrders: false,
        newCustomers: false,
        failedDeliveriesAtLeast: 0,
        failedDeliveriesLookbackDays: 90,
        ...opts.risk,
      });
    }
    const courier = await world.courier(ops, geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId, {
      ...(opts.customer ? { customer: opts.customer } : {}),
    });
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    expect(offer.courierId).toBe(courier.userId);
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    return { ...priced, courier, ...placed, deliveryId: delivery.id };
  }

  /** Assigned, then picked up and on the way to the customer. */
  async function enRoute(opts: Parameters<typeof assigned>[0] = {}) {
    const t = await assigned(opts);
    await act(t.courier.auth, t.deliveryId, 'arrived').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(t.courier.auth, t.deliveryId, 'picked-up').expect(200);
    await act(t.courier.auth, t.deliveryId, 'departed').expect(200);
    return t;
  }

  const confirmation = (deliveryId: string) =>
    prisma.deliveryConfirmation.findFirstOrThrow({
      where: { deliveryId },
      orderBy: { createdAt: 'desc' },
    });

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
  });

  afterAll(async () => {
    await app.close();
  });

  it('without a threshold, or below it, cash deliveries need no PIN and work as before', async () => {
    for (const threshold of [null, '170001']) {
      const t = await enRoute({ threshold });
      const d = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
      expect(d.pinRequired).toBe(false);
      expect(await prisma.deliveryConfirmation.count({ where: { deliveryId: t.deliveryId } })).toBe(
        0,
      );
      const view = await pinOf(t.customer.auth, t.orderId).expect(200);
      expect(view.body.data).toMatchObject({ pinRequired: false, state: null });
      expect(errorOf(await issue(t.customer.auth, t.orderId))).toEqual([409, 'PIN_NOT_AVAILABLE']);
      const current = await http()
        .get('/api/v1/courier/deliveries/current')
        .set(t.courier.auth)
        .expect(200);
      expect(current.body.data).toMatchObject({
        orderId: t.orderId,
        pinRequired: false,
        handover: null,
      });
      await act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: CASH }).expect(200);
    }
  });

  it('at the threshold: the customer gets a code, the courier never sees it, and it confirms the handover', async () => {
    const t = await enRoute({ threshold: CASH });
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect(d.pinRequired).toBe(true);

    // Before the customer opened the code: nothing can match, nothing is counted.
    const early = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: '123456',
    });
    expect(errorOf(early)).toEqual([422, 'PIN_NOT_ISSUED']);
    expect((await confirmation(t.deliveryId)).attempts).toBe(0);
    const before = await pinOf(t.customer.auth, t.orderId).expect(200);
    expect(before.body.data).toMatchObject({ pinRequired: true, state: 'NOT_ISSUED' });
    expect(before.body.data.pin).toBeUndefined();

    const issued = await issue(t.customer.auth, t.orderId).expect(200);
    const pin = issued.body.data.pin as string;
    expect(pin).toMatch(/^[0-9]{6}$/);
    expect(issued.body.data).toMatchObject({ pinRequired: true, state: 'ACTIVE', attemptsLeft: 5 });

    // Stored only as a keyed hash.
    const row = await confirmation(t.deliveryId);
    expect(row.pinHash).toMatch(/^[0-9a-f]{64}$/);
    expect(row.pinHash).not.toContain(pin);
    // The customer's later reads and the courier's view never carry the code.
    const later = await pinOf(t.customer.auth, t.orderId).expect(200);
    expect(later.body.data.pin).toBeUndefined();
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(current.body.data).toMatchObject({
      pinRequired: true,
      handover: { state: 'ACTIVE', attemptsLeft: 5 },
    });
    expect(JSON.stringify(current.body.data)).not.toMatch(/"pin"/);

    const missing = await act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: CASH });
    expect(errorOf(missing)).toEqual([422, 'PIN_REQUIRED']);

    const done = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin,
    }).expect(200);
    expect(done.body.data).toMatchObject({ to: 'DELIVERED', collectionOutcome: 'EXACT' });
    expect(await confirmation(t.deliveryId)).toMatchObject({
      status: 'CONFIRMED',
      method: 'PIN',
      confirmedBy: t.courier.userId,
      attempts: 0,
    });
    // After the handover there is no new code.
    expect(errorOf(await issue(t.customer.auth, t.orderId))).toEqual([409, 'PIN_NOT_AVAILABLE']);
  });

  it('wrong codes are counted even though the request fails, and lock the code at the limit', async () => {
    const t = await enRoute({ maxAttempts: 3 });
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;

    const first = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: wrongPin(pin),
    });
    expect(errorOf(first)).toEqual([422, 'PIN_INCORRECT']);
    expect(first.body.error.details).toEqual([{ field: 'attemptsLeft', issue: '2' }]);
    expect((await confirmation(t.deliveryId)).attempts).toBe(1); // committed, not rolled back

    // A new code from the customer replaces the old one but keeps the count.
    const second = (await issue(t.customer.auth, t.orderId).expect(200)).body.data;
    expect(second.attemptsLeft).toBe(2);
    if (second.pin !== pin) {
      const old = await act(t.courier.auth, t.deliveryId, 'delivered', {
        collectedMinor: CASH,
        pin,
      });
      expect(errorOf(old)).toEqual([422, 'PIN_INCORRECT']);
    } else {
      // 1 in 10 000: the new code happens to equal the old; spend the attempt another way.
      await act(t.courier.auth, t.deliveryId, 'delivered', {
        collectedMinor: CASH,
        pin: wrongPin(pin),
      });
    }
    const last = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: wrongPin(second.pin as string),
    });
    expect(errorOf(last)).toEqual([409, 'PIN_LOCKED']);
    expect(await confirmation(t.deliveryId)).toMatchObject({ status: 'LOCKED', attempts: 3 });

    // Locked: even the right code fails, and the customer cannot get a new one.
    const right = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: second.pin,
    });
    expect(errorOf(right)).toEqual([409, 'PIN_LOCKED']);
    expect(errorOf(await issue(t.customer.auth, t.orderId))).toEqual([409, 'PIN_LOCKED']);
    const view = await pinOf(t.customer.auth, t.orderId).expect(200);
    expect(view.body.data).toMatchObject({ state: 'LOCKED', attemptsLeft: 0 });
    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect(d.status).toBe('EN_ROUTE');
  });

  it('parallel wrong codes are counted exactly up to the limit', async () => {
    const t = await enRoute({ maxAttempts: 3 });
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const results = await Promise.all(
      Array.from({ length: 6 }, () =>
        act(t.courier.auth, t.deliveryId, 'delivered', {
          collectedMinor: CASH,
          pin: wrongPin(pin),
        }),
      ),
    );
    const codes = results.map((r) => r.body.error?.code as string).sort();
    expect(codes.filter((c) => c === 'PIN_INCORRECT')).toHaveLength(2);
    expect(codes.filter((c) => c === 'PIN_LOCKED')).toHaveLength(4);
    expect(await confirmation(t.deliveryId)).toMatchObject({ status: 'LOCKED', attempts: 3 });
  });

  it('a correct code with a cash amount that fails leaves the delivery and the code unchanged', async () => {
    const t = await enRoute();
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const bad = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: '9999999999999999', // above the 10^15 cap: refused by payments
      pin,
    });
    expect(bad.status).toBe(400);
    expect(await confirmation(t.deliveryId)).toMatchObject({ status: 'ACTIVE', attempts: 0 });
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).status).toBe(
      'EN_ROUTE',
    );
    await act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: CASH, pin }).expect(200);
  });

  it('parallel correct deliveries with different keys: exactly one wins', async () => {
    const t = await enRoute();
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const results = await Promise.all(
      Array.from({ length: 4 }, () =>
        act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: CASH, pin }),
      ),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    expect(await confirmation(t.deliveryId)).toMatchObject({ status: 'CONFIRMED', attempts: 0 });
    expect(await prisma.payment.count({ where: { orderId: t.orderId, status: 'COLLECTED' } })).toBe(
      1,
    );
  });

  it('an expired code cannot be used, costs nothing, and the customer can get a new one', async () => {
    const t = await enRoute();
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const row = await confirmation(t.deliveryId);
    // Time passes: move the expiry into the past (the guard allows it; it fixes only bindings).
    await prisma.$executeRaw`
      UPDATE delivery_confirmations SET issued_at = now() - interval '3 hours',
             expires_at = now() - interval '1 hour' WHERE id = ${row.id}::uuid`;
    const expired = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin,
    });
    expect(errorOf(expired)).toEqual([422, 'PIN_EXPIRED']);
    expect((await confirmation(t.deliveryId)).attempts).toBe(0);
    expect((await pinOf(t.customer.auth, t.orderId).expect(200)).body.data.state).toBe('EXPIRED');
    const fresh = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: fresh,
    }).expect(200);
  });

  it('another customer cannot see or issue the code (404), and only the order customer is bound', async () => {
    const t = await assigned();
    const stranger = await world.customer();
    expect(errorOf(await pinOf(stranger.auth, t.orderId))).toEqual([404, 'ORDER_NOT_FOUND']);
    expect(errorOf(await issue(stranger.auth, t.orderId))).toEqual([404, 'ORDER_NOT_FOUND']);
    expect((await confirmation(t.deliveryId)).customerId).toBe(t.customer.userId);
  });

  it("a release voids the code; a released courier cannot spend the next one's attempts", async () => {
    const t = await assigned();
    await issue(t.customer.auth, t.orderId).expect(200);
    const firstRow = await confirmation(t.deliveryId);
    // A second courier comes online; the release offers the delivery to them.
    const other = await world.courier(ops, t.geo.cityId, { online: true, location: near });
    await act(t.courier.auth, t.deliveryId, 'release', { reason: 'Vehicle problem' }).expect(200);
    expect(
      (await prisma.deliveryConfirmation.findUniqueOrThrow({ where: { id: firstRow.id } })).status,
    ).toBe('SUPERSEDED');
    expect((await pinOf(t.customer.auth, t.orderId).expect(200)).body.data).toMatchObject({
      pinRequired: true,
      confirmationId: null,
      state: null,
    });

    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'PENDING' },
    });
    expect(offer.courierId).toBe(other.userId);
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(other.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const second = await confirmation(t.deliveryId);
    expect(second.id).not.toBe(firstRow.id);
    expect(second).toMatchObject({ status: 'PENDING', attempts: 0 });
    const view = (await pinOf(t.customer.auth, t.orderId).expect(200)).body.data;
    expect(view).toMatchObject({ confirmationId: second.id, state: 'NOT_ISSUED' });
    const fresh = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;

    // The new courier is on the way (the only state where a code is compared) ...
    await act(other.auth, t.deliveryId, 'arrived').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(other.auth, t.deliveryId, 'picked-up').expect(200);
    await act(other.auth, t.deliveryId, 'departed').expect(200);
    // ... and the released courier guesses: refused as no longer theirs, and nothing is counted.
    const stale = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: wrongPin(fresh),
    });
    expect(errorOf(stale)).toEqual([409, 'ASSIGNMENT_NOT_CURRENT']);
    expect((await confirmation(t.deliveryId)).attempts).toBe(0);
    await act(other.auth, t.deliveryId, 'delivered', { collectedMinor: CASH, pin: fresh }).expect(
      200,
    );
  });

  it('support confirms a locked handover (audited); the courier still records the cash', async () => {
    const t = await enRoute({ maxAttempts: 1 });
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const locked = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: wrongPin(pin),
    });
    expect(errorOf(locked)).toEqual([409, 'PIN_LOCKED']);

    const support = await world.staff('SUPPORT');
    // Support finds it in the list of handovers waiting for a code, locked first; no code there.
    const pending = await http()
      .get(`/api/v1/admin/deliveries/handover-pending?marketId=${t.geo.marketId}`)
      .set(support)
      .expect(200);
    expect(pending.body.data).toEqual([
      expect.objectContaining({
        deliveryId: t.deliveryId,
        orderId: t.orderId,
        state: 'LOCKED',
        attemptsLeft: 0,
        deliveryStatus: 'EN_ROUTE',
      }),
    ]);
    expect(JSON.stringify(pending.body.data)).not.toMatch(/"pin"/);
    // Unfiltered (as the console asks): locked handovers come first, however recent, so the cap
    // never hides one.
    const all = (
      await http().get('/api/v1/admin/deliveries/handover-pending').set(support).expect(200)
    ).body.data as { deliveryId: string; state: string }[];
    const at = all.findIndex((h) => h.deliveryId === t.deliveryId);
    expect(at).toBeGreaterThanOrEqual(0);
    expect(all.slice(0, at + 1).every((h) => h.state === 'LOCKED')).toBe(true);
    const tooShort = await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/handover-confirmation`)
      .set(support)
      .send({ reason: 'x' });
    expect(tooShort.status).toBe(400);
    const confirmed = await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/handover-confirmation`)
      .set(support)
      .send({ reason: 'Called the customer on the order phone; confirmed name and items' })
      .expect(200);
    expect(confirmed.body.data).toEqual({ state: 'CONFIRMED', attemptsLeft: 0 });
    const row = await confirmation(t.deliveryId);
    expect(row).toMatchObject({ status: 'CONFIRMED', method: 'SUPPORT' });
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'delivery.handover_confirmed_by_support', resourceId: t.deliveryId },
    });
    expect(audit.actorId).toBe(row.confirmedBy);
    expect(JSON.stringify(audit.metadata)).not.toContain(pin);
    const twice = await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/handover-confirmation`)
      .set(support)
      .send({ reason: 'Again' });
    expect(errorOf(twice)).toEqual([409, 'HANDOVER_ALREADY_CONFIRMED']);

    // The courier hears of it in the courier app (the worker's notification recorder, run here on
    // the real outbox row), so the code field goes away without waiting for a refresh.
    const outbox = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: t.deliveryId, eventType: 'delivery.handover_confirmed' },
    });
    expect(outbox.payload).toEqual({
      deliveryId: t.deliveryId,
      orderId: t.orderId,
      courierId: t.courier.userId,
      method: 'SUPPORT',
    });
    const registry = new EventHandlerRegistry();
    new NotificationRecorder(
      registry,
      new OrderParties(prisma),
      new OutboxWriter(),
      new TicketParties(prisma),
      new MerchantQueries(prisma),
    ).onModuleInit();
    const delivered = await dispatchIntegrationEvent(
      {
        messageId: outbox.id,
        eventType: outbox.eventType,
        aggregateType: outbox.aggregateType,
        aggregateId: outbox.aggregateId,
        aggregateVersion: null,
        payload: outbox.payload as Record<string, unknown>,
        headers: {},
        occurredAt: outbox.createdAt.toISOString(),
      },
      registry,
      new ProcessedMessages(prisma),
    );
    expect(delivered).toBe(1);
    const inbox = await http().get('/api/v1/me/notifications').set(t.courier.auth).expect(200);
    expect(inbox.body.data.items).toEqual([
      expect.objectContaining({
        type: 'DELIVERY_HANDOVER_CONFIRMED',
        data: { deliveryId: t.deliveryId },
        readAt: null,
      }),
    ]);

    // Support confirmed the handover, not the cash: the courier records it without a code.
    const done = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: '160000',
    }).expect(200);
    expect(done.body.data.collectionOutcome).toBe('SHORT');
    const after = await http()
      .get(`/api/v1/admin/deliveries/handover-pending?marketId=${t.geo.marketId}`)
      .set(support)
      .expect(200);
    expect(after.body.data).toEqual([]);

    // A customer or a courier cannot use the support route.
    const denied = await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/handover-confirmation`)
      .set(t.courier.auth)
      .send({ reason: 'I delivered it' });
    expect(denied.status).toBe(403);
  });

  it('the database keeps the rules: final rows, no rewinding, no plaintext, fixed requirement', async () => {
    const t = await enRoute();
    const pin = (await issue(t.customer.auth, t.orderId).expect(200)).body.data.pin as string;
    const row = await confirmation(t.deliveryId);
    const check = /check|violat|cannot|final|fixed/i;
    await prisma.$executeRaw`UPDATE delivery_confirmations SET attempts = 2 WHERE id = ${row.id}::uuid`;
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET attempts = 1 WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(check);
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET pin_hash = ${pin} WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(check);
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET customer_id = ${t.courier.userId}::uuid
                          WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(check);
    // SUPPORT without a reason is refused even when the reason is NULL (not just blank).
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET status = 'CONFIRMED', method = 'SUPPORT',
                          confirmed_at = now(), confirmed_by = ${t.courier.userId}::uuid,
                          support_reason = NULL WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(check);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET pin_required = false WHERE id = ${t.deliveryId}::uuid`,
    ).rejects.toThrow(check);
    await expect(
      prisma.$executeRaw`DELETE FROM delivery_confirmations WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/permission denied/i);

    await act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: CASH, pin }).expect(200);
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET status = 'ACTIVE', method = NULL,
                          confirmed_at = NULL, confirmed_by = NULL WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(check);
  });

  it('the default validity is 30 minutes and the customer may get at most the configured codes', async () => {
    const t = await enRoute({ maxIssues: 2 });
    await issue(t.customer.auth, t.orderId).expect(200);
    const row = await confirmation(t.deliveryId);
    expect(row.validityMinutes).toBe(60); // the market override in this test
    expect(row.maxIssues).toBe(2);
    const second = await issue(t.customer.auth, t.orderId).expect(200);
    expect(second.body.data.issuesLeft).toBe(0);
    expect(errorOf(await issue(t.customer.auth, t.orderId))).toEqual([409, 'PIN_ISSUE_LIMIT']);
    // The last code still works.
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: CASH,
      pin: second.body.data.pin as string,
    }).expect(200);
    // The database refuses going past the snapshot, whatever the code does.
    await expect(
      prisma.$executeRaw`UPDATE delivery_confirmations SET max_issues = 5 WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow();
  });

  it('platform default: 6 digits, 5 wrong codes, 30 minutes, 3 codes', async () => {
    const t = await assigned();
    const row = await confirmation(t.deliveryId);
    expect(row).toMatchObject({ maxAttempts: 5, validityMinutes: 30, maxIssues: 3 });
  });

  it('risk rule "every cash order": no threshold needed', async () => {
    const t = await assigned({ threshold: null, risk: { allCashOrders: true } });
    expect(
      (await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).pinRequired,
    ).toBe(true);
  });

  it('risk rule "new customers": a first-time customer needs the PIN', async () => {
    const t = await assigned({ threshold: null, risk: { newCustomers: true } });
    expect(
      (await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).pinRequired,
    ).toBe(true);
  });

  it('risk rule "prior failed deliveries": only failures the customer caused, only recent ones', async () => {
    const customer = await world.customer();
    // Two earlier orders of this customer failed: one because they were unreachable (counts),
    // one because of the courier (does not count). Recorded as the history row delivery writes.
    const earlier = await assigned({ threshold: null, customer });
    await prisma.$executeRaw`
      INSERT INTO order_status_history (id, order_id, from_status, to_status, actor_type, reason_code, created_at)
      VALUES (gen_random_uuid(), ${earlier.orderId}::uuid, 'READY', 'FULFILLMENT_FAILED', 'SUPPORT', 'CUSTOMER_UNREACHABLE', now()),
             (gen_random_uuid(), ${earlier.orderId}::uuid, 'READY', 'FULFILLMENT_FAILED', 'SUPPORT', 'COURIER_PROBLEM', now()),
             (gen_random_uuid(), ${earlier.orderId}::uuid, 'READY', 'FULFILLMENT_FAILED', 'SUPPORT', 'CUSTOMER_REFUSED', now() - interval '200 days')`;
    // The customer may have one active cash order (D-021): end each order before the next.
    const cancel = (orderId: string) =>
      http()
        .post(`/api/v1/admin/orders/${orderId}/cancel`)
        .set(ops)
        .set('Idempotency-Key', key())
        .send({ reasonCode: 'DUPLICATE_ORDER', note: 'test setup', inventory: 'RELEASE' })
        .expect(200);
    await cancel(earlier.orderId);
    const needs = async (atLeast: number) => {
      const t = await assigned({
        threshold: null,
        customer,
        risk: { failedDeliveriesAtLeast: atLeast, failedDeliveriesLookbackDays: 90 },
      });
      const required = (await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } }))
        .pinRequired;
      await cancel(t.orderId);
      return required;
    };
    expect(await needs(1)).toBe(true); // one recent customer-caused failure
    expect(await needs(2)).toBe(false); // the courier's and the old one do not count
  });
});
