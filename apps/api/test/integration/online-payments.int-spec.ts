import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import {
  OnlinePaymentsService,
  PaymentDeadlineService,
} from '../../src/modules/payments/payments.public.js';

/**
 * T-PAYMENT-001 S1 (ADR-0036): the online payment aggregate end to end, against real PostgreSQL.
 * The fake sandbox provider plays the hosted page; nothing here is a browser claim.
 */
describe('Online payments (real API + PostgreSQL, fake sandbox provider)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  let deadlines: PaymentDeadlineService;
  let lifecycle: OrderLifecycle;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    deadlines = app.get(PaymentDeadlineService);
    lifecycle = app.get(OrderLifecycle);
    w.fake.setDefaultScenario('session');
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
  const paymentOf = (orderId: string) =>
    w.prisma.payment.findFirstOrThrow({ where: { orderId, method: 'ONLINE' } });
  const orderRow = (orderId: string) =>
    w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const ledgerKinds = async (paymentOrderId: string) =>
    (
      await w.prisma.ledgerTransaction.findMany({
        where: { sourceId: { contains: paymentOrderId } },
        select: { kind: true },
      })
    ).map((t) => t.kind);
  const sync = (attemptId: string) => online.syncAttempt(attemptId, 'SYSTEM');
  /** What a webhook or reconciliation would report for a paid session right now. */
  const paidReport = async (attemptId: string) => {
    const out = await w.fake.status({
      providerPaymentId: '',
      providerSessionRef: w.fake.sessionRefOf(attemptId),
    });
    if (out.kind !== 'SUCCEEDED' || !out.capture) throw new Error('session is not paid');
    return {
      kind: 'CAPTURED' as const,
      source: 'RECONCILIATION' as const,
      amountMinor: out.capture.amountMinor,
      currency: out.capture.currency,
      providerPaymentRef: out.providerPaymentId,
      metadata: out.capture.metadata,
      livemode: out.capture.livemode,
      account: out.capture.account,
    };
  };
  const report = async (attemptId: string) => {
    const obs = await paidReport(attemptId);
    return w.prisma.$transaction((tx) => online.applyProviderObservation(tx, attemptId, obs));
  };
  const openCases = (paymentId: string) =>
    w.prisma.paymentReconciliationCase.findMany({
      where: { paymentId, status: { not: 'RESOLVED' } },
      orderBy: { createdAt: 'asc' },
    });

  it('offers online payment only when card, the window and a route all exist', async () => {
    const refused = async () => {
      const { quote } = await w.quoteOnline();
      return [quote.status, quote.body.error?.code];
    };
    expect(await refused()).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']); // nothing configured
    await w.enableOnline({ window: false, route: false });
    expect(await refused()).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']); // card only
    await w.enableOnline({ route: false });
    expect(await refused()).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']); // no route
    await w.enableOnline();
    const { quote } = await w.quoteOnline();
    expect(quote.status).toBe(201);
    expect(quote.body.data.paymentMethod).toBe('ONLINE');
  });

  it('places an online order at AWAITING_PAYMENT without placing it for the merchant', async () => {
    const { orderId, order, customer } = await w.placeOnline();
    expect(order.status).toBe('AWAITING_PAYMENT');
    const row = await orderRow(orderId);
    expect(row.placedAt).toBeNull();
    expect(row.acceptanceDeadline).toBeNull();
    expect(row.paymentDeadline).not.toBeNull();
    expect(row.cashRoundingMinor).toBe(0n);
    const payment = await paymentOf(orderId);
    expect(payment).toMatchObject({
      status: 'PENDING',
      collectionMode: 'CAPTURE_AT_CHECKOUT',
      expectedMinor: row.exactPayableMinor,
      capturedMinor: 0n,
      maxAttempts: 3,
    });
    expect(payment.paymentDeadline?.getTime()).toBe(row.paymentDeadline?.getTime());
    expect(
      await w.prisma.outboxMessage.count({
        where: { aggregateId: orderId, eventType: 'order.placed' },
      }),
    ).toBe(0);
    const reservations = await w.prisma.inventoryReservation.findMany({ where: { orderId } });
    for (const r of reservations)
      expect(r.expiresAt?.getTime()).toBe(row.paymentDeadline?.getTime());
    const view = await w
      .http()
      .get(`/api/v1/orders/${orderId}/payment`)
      .set(customer.auth)
      .expect(200);
    expect(view.body.data).toMatchObject({
      status: 'PENDING',
      attemptsRemaining: 3,
      attempt: null,
    });
  });

  it('starts a hosted session, returns the same one on retry, and never stores it in the open', async () => {
    const { orderId, customer } = await w.placeOnline();
    w.fake.calls.length = 0;
    const first = await w.checkout(customer, orderId).expect(200);
    expect(first.body.data.redirectUrl).toMatch(/^https?:\/\//);
    const again = await w.checkout(customer, orderId).expect(200);
    expect(again.body.data.attemptId).toBe(first.body.data.attemptId);
    expect(again.body.data.redirectUrl).toBe(first.body.data.redirectUrl);
    expect(w.fake.calls.filter((c) => c.op === 'initiate')).toHaveLength(1);
    const attempt = await attemptOf(orderId);
    expect(attempt).toMatchObject({
      status: 'REQUIRES_ACTION',
      sequence: 1,
      idempotencyKey: `payment-attempt:${attempt.id}`,
    });
    expect((await paymentOf(orderId)).status).toBe('REQUIRES_ACTION');
    const view = await w
      .http()
      .get(`/api/v1/orders/${orderId}/payment`)
      .set(customer.auth)
      .expect(200);
    expect(JSON.stringify(view.body)).not.toContain(first.body.data.redirectUrl);
    expect(view.body.data.attempt).toMatchObject({ status: 'REQUIRES_ACTION', sequence: 1 });
    await w
      .http()
      .post(`/api/v1/orders/${orderId}/payment/checkout-session`)
      .set(customer.auth)
      .expect(400); // no key
    await w.checkout(customer, orderId, 'short').expect(400);
  });

  it('confirms nothing from the browser: only the provider read places the order', async () => {
    const { orderId, customer } = await w.placeOnline();
    const session = await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    // The customer lands on the success page, but the provider has not been paid.
    await w.http().get(`/api/v1/orders/${orderId}/payment`).set(customer.auth).expect(200);
    expect((await sync(attempt.id))?.outcome).not.toBe('APPLIED'); // OPEN session: nothing to apply
    expect((await orderRow(orderId)).status).toBe('AWAITING_PAYMENT');
    expect(session.body.data.redirectUrl).toBeDefined();
  });

  it('captures: order PLACED with the acceptance clock from payment time, P1 + P2 posted once', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id), { feeMinor: 3000n });
    const [a, b] = await Promise.all([sync(attempt.id), sync(attempt.id)]);
    expect([a?.outcome, b?.outcome].sort()).toEqual(['APPLIED', 'DUPLICATE']);
    expect(await sync(attempt.id)).toBeNull(); // a finished attempt is not read again
    expect((await report(attempt.id)).outcome).toBe('DUPLICATE'); // a late webhook is harmless
    const order = await orderRow(orderId);
    expect(order.status).toBe('PLACED');
    expect(order.acceptanceDeadline!.getTime() - order.placedAt!.getTime()).toBe(8 * 60_000);
    expect(order.placedAt!.getTime()).toBeGreaterThan(order.createdAt.getTime());
    const payment = await paymentOf(orderId);
    expect(payment).toMatchObject({ status: 'CAPTURED', capturedMinor: order.exactPayableMinor });
    expect(payment.primaryAttemptId).toBe(attempt.id);
    expect(await attemptOf(orderId)).toMatchObject({
      status: 'CAPTURED',
      captureRole: 'PRIMARY',
      capturedMinor: order.exactPayableMinor,
    });
    expect(
      await w.prisma.outboxMessage.count({
        where: { aggregateId: orderId, eventType: 'order.placed' },
      }),
    ).toBe(1);
    expect(
      await w.prisma.outboxMessage.count({
        where: { aggregateId: payment.id, eventType: 'payment.captured' },
      }),
    ).toBe(1);
    const captured = await w.prisma.paymentTransition.count({
      where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
    });
    expect(captured).toBe(1);
    const kinds = await w.prisma.ledgerTransaction.findMany({
      where: { sourceId: attempt.id },
      select: { kind: true },
    });
    expect(kinds.map((k) => k.kind).sort()).toEqual(['online.captured', 'online.provider_fee']);
    const history = await w.prisma.orderStatusHistory.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((h) => h.toStatus)).toEqual(['AWAITING_PAYMENT', 'PLACED']);
    expect(await openCases(payment.id)).toEqual([]);
    expect(await ledgerKinds(orderId)).toBeDefined();
  });

  it('on delivery, books P3 so the prepayment account nets to zero for the order', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await sync(attempt.id);
    const actor = { type: 'MERCHANT' as const, id: null };
    for (const to of ['ACCEPTED', 'PREPARING', 'READY'] as const) {
      await w.prisma.$transaction((tx) => lifecycle.apply(tx, { orderId, to, actor }));
    }
    const adapter = app.get(OrderFulfilmentAdapter);
    await w.prisma.$transaction((tx) => adapter.complete(tx, orderId, null, 'PLATFORM'));
    expect((await orderRow(orderId)).status).toBe('COMPLETED');
    const completed = await w.prisma.ledgerTransaction.findFirst({
      where: { sourceId: (await paymentOf(orderId)).id, kind: 'online.order_completed' },
      include: { entries: { include: { account: true } } },
    });
    expect(completed).not.toBeNull();
    const prepay = await w.prisma.ledgerEntry.findMany({
      where: {
        account: { code: 'customer_prepayments' },
        transaction: {
          OR: [{ sourceId: attempt.id }, { sourceId: (await paymentOf(orderId)).id }],
        },
      },
    });
    const net = prepay.reduce(
      (sum, e) => sum + (e.direction === 'CREDIT' ? e.amountMinor : -e.amountMinor),
      0n,
    );
    expect(net).toBe(0n);
  });

  it('concurrent captures of one attempt produce one transition and one P1', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    const results = await Promise.all([1, 2, 3, 4].map(() => sync(attempt.id)));
    expect(results.filter((r) => r?.outcome === 'APPLIED')).toHaveLength(1);
    expect(
      await w.prisma.ledgerTransaction.count({
        where: { sourceId: attempt.id, kind: 'online.captured' },
      }),
    ).toBe(1);
    expect(
      await w.prisma.paymentTransition.count({
        where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
      }),
    ).toBe(1);
  });

  it('a second paid session on one attempt is a STATE_CONFLICT case, never a second capture', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    const ref = w.fake.sessionRefOf(attempt.id);
    w.fake.pay(ref);
    await sync(attempt.id);
    w.fake.pay(ref); // a second paid tab on the same session, seen on the next read
    expect((await report(attempt.id)).outcome).toBe('ANOMALY');
    const payment = await paymentOf(orderId);
    expect(payment.capturedMinor).toBe((await orderRow(orderId)).exactPayableMinor);
    const cases = await openCases(payment.id);
    const conflict = cases.find((c) => c.kind === 'STATE_CONFLICT');
    expect(conflict).toBeDefined();
    expect(JSON.stringify(conflict!.evidence)).toContain(w.fake.paymentsOf(ref)[1]!);
    expect(
      await w.prisma.ledgerTransaction.count({
        where: { sourceId: attempt.id, kind: 'online.captured' },
      }),
    ).toBe(1);
  });

  it('refuses a capture with the wrong amount or identity as UNAPPLIED, leaving the order alone', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id), { amountMinor: 1n });
    const result = await sync(attempt.id);
    expect(result).toMatchObject({ captureRole: 'UNAPPLIED' });
    expect((await orderRow(orderId)).status).toBe('AWAITING_PAYMENT');
    const payment = await paymentOf(orderId);
    expect(payment.capturedMinor).toBe(0n);
    expect(payment.primaryAttemptId).toBeNull();
    const cases = await openCases(payment.id);
    expect(cases.map((c) => [c.kind, c.status])).toEqual([['AMOUNT_MISMATCH', 'ESCALATED']]);
  });

  it('cancels at deadline + grace with PAYMENT_EXPIRED; a later capture is UNAPPLIED', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    expect(await deadlines.runDeadline(orderId)).toBe('NOT_DUE');
    await w.ageWindow(orderId, 905); // 900 s window + 60 s grace not yet over ...
    expect(await deadlines.runDeadline(orderId)).toBe('EXPIRE_REQUESTED');
    expect(await deadlines.runDeadline(orderId)).toBe('NOOP'); // requested once
    expect((await orderRow(orderId)).status).toBe('AWAITING_PAYMENT');
    await w.ageWindow(orderId, 3600);
    // The customer paid just before the provider ended the session.
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    expect(await deadlines.runDeadline(orderId)).toBe('CANCELLED');
    const order = await orderRow(orderId);
    expect(order).toMatchObject({ status: 'CANCELLED', closedReason: 'PAYMENT_EXPIRED' });
    expect((await paymentOf(orderId)).status).toBe('EXPIRED');
    const reservations = await w.prisma.inventoryReservation.findMany({ where: { orderId } });
    expect(reservations.every((r) => r.status !== 'ACTIVE')).toBe(true);
    const result = await sync(attempt.id);
    expect(result?.captureRole).toBe('UNAPPLIED');
    expect((await orderRow(orderId)).status).toBe('CANCELLED');
    const cases = await openCases((await paymentOf(orderId)).id);
    expect(cases.map((c) => [c.kind, c.status])).toEqual([['UNAPPLIED_CAPTURE', 'ESCALATED']]);
    // S4: the money is booked as a refund liability (P10, or P11a when unidentified) and refunded.
    expect(
      await w.prisma.ledgerTransaction.count({
        where: { sourceId: attempt.id, kind: { startsWith: 'online.unapplied' } },
      }),
    ).toBe(1);
    expect(await w.prisma.refund.count({ where: { attemptId: attempt.id } })).toBe(1);
  });

  it('a capture racing the deadline ends in exactly one consistent state', async () => {
    for (let round = 0; round < 3; round += 1) {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      await w.ageWindow(orderId, 3600);
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      await Promise.all([deadlines.runDeadline(orderId), sync(attempt.id)]);
      await sync(attempt.id);
      const order = await orderRow(orderId);
      const payment = await paymentOf(orderId);
      if (order.status === 'PLACED') {
        expect(payment.status).toBe('CAPTURED');
      } else {
        expect(order.status).toBe('CANCELLED');
        expect(payment.status).toBe('EXPIRED');
        expect((await attemptOf(orderId)).captureRole).toBe('UNAPPLIED');
      }
    }
  });

  it('closing a captured order creates one automatic refund and never throws', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await sync(attempt.id);
    await w.prisma.$transaction((tx) =>
      lifecycle.apply(tx, {
        orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
    expect((await orderRow(orderId)).status).toBe('REJECTED');
    const payment = await paymentOf(orderId);
    expect(payment.status).toBe('CAPTURED');
    expect(await openCases(payment.id)).toEqual([]);
    const refunds = await w.prisma.refund.findMany({ where: { paymentId: payment.id } });
    expect(refunds).toHaveLength(1);
    expect(refunds[0]).toMatchObject({
      status: 'REQUESTED',
      origin: 'AUTOMATIC',
      liability: 'PREPAYMENT',
      amountMinor: payment.capturedMinor,
      triggerKey: `order-closed:${orderId}`,
    });
  });

  it('holds no database lock or open transaction while the provider is called', async () => {
    const { orderId, customer } = await w.placeOnline();
    const probes: string[] = [];
    w.fake.beforeCall = async (op) => {
      await w.withOwner(async (db) => {
        // NOWAIT fails when another transaction holds a row lock on any aggregate row.
        await db.query('BEGIN');
        await db.query('SELECT 1 FROM orders WHERE id = $1 FOR UPDATE NOWAIT', [orderId]);
        await db.query(
          "SELECT 1 FROM payments WHERE order_id = $1 AND method = 'ONLINE' FOR UPDATE NOWAIT",
          [orderId],
        );
        const attempts = await db.query(
          'SELECT status FROM payment_attempts WHERE payment_id IN (SELECT id FROM payments WHERE order_id = $1) FOR UPDATE NOWAIT',
          [orderId],
        );
        await db.query('ROLLBACK');
        // The attempt is already committed (CREATED) before the provider is called.
        probes.push(`${op}:${attempts.rows.map((r: { status: string }) => r.status).join(',')}`);
      });
    };
    try {
      await w.checkout(customer, orderId).expect(200);
    } finally {
      w.fake.beforeCall = undefined;
    }
    expect(probes).toEqual(['initiate:CREATED']);
  });

  it('replays a lost create response with the same key: one provider session, one attempt', async () => {
    w.fake.setDefaultScenario('session-lost-response');
    try {
      const { orderId, customer } = await w.placeOnline();
      w.fake.calls.length = 0;
      const lost = await w.checkout(customer, orderId).expect(409);
      expect(lost.body.error.code).toBe('PAYMENT_START_UNCERTAIN');
      expect((await attemptOf(orderId)).status).toBe('UNKNOWN');
      const retry = await w.checkout(customer, orderId).expect(200);
      expect(retry.body.data.redirectUrl).toMatch(/^https?:\/\//);
      const attempts = await w.prisma.paymentAttempt.findMany({
        where: { payment: { orderId } },
      });
      expect(attempts).toHaveLength(1);
      expect(attempts[0]!.status).toBe('REQUIRES_ACTION');
      const keys = new Set(w.fake.calls.filter((c) => c.op === 'initiate').map((c) => c.key));
      expect(keys.size).toBe(1);
    } finally {
      w.fake.setDefaultScenario('session');
    }
  });

  it('says on a cash quote whether the order could be paid online', async () => {
    const customer = await w.world.customer();
    const { addressId } = await w.quoteOnline(customer);
    const cashQuote = async () =>
      (
        await w
          .http()
          .post('/api/v1/checkout/quote')
          .set(customer.auth)
          .send({ addressId, paymentMethod: 'CASH' })
          .expect(201)
      ).body.data as { quoteId: string; paymentMethod: string; onlineAvailable: boolean };
    const offered = await cashQuote();
    expect(offered).toMatchObject({ paymentMethod: 'CASH', onlineAvailable: true });
    const stored = () =>
      w.http().get(`/api/v1/checkout/quotes/${offered.quoteId}`).set(customer.auth).expect(200);
    expect((await stored()).body.data.onlineAvailable).toBe(true);
    await w.prisma.paymentProviderConfig.updateMany({
      where: { providerKey: 'fake-sandbox' },
      data: { enabled: false },
    });
    try {
      expect((await cashQuote()).onlineAvailable).toBe(false);
      expect((await stored()).body.data.onlineAvailable).toBe(false);
    } finally {
      await w.enableOnline({ card: false, window: false });
    }
  });

  it('never offers online for an order for a later time, on creating, reading or placing', async () => {
    const market = w.geo.marketId;
    await w.order.setPolicy(w.ops, 'order.scheduled', 'MARKET', market, {
      enabled: true,
      daysAhead: 3,
      windowMinutes: 60,
      minNoticeMinutes: 120,
      answerMinutes: 30,
      minAnswerMinutes: 10,
      travelAllowanceMinutes: 30,
      cancelDeadlineMinutes: 120,
      completedOrdersForCash: 1,
      newOpenOrders: 1,
      establishedOpenOrders: 2,
      defaultOrdersPerWindow: 5,
    });
    const types = await w.http().get('/api/v1/admin/store-types').set(w.ops).expect(200);
    const type = (types.body.data as { id: string; code: string }[]).find(
      (t) => t.code === 'RESTAURANT',
    )!;
    await w
      .http()
      .put(`/api/v1/admin/store-types/${type.id}/markets/${market}/later-orders`)
      .set(w.ops)
      .send({ allowed: true })
      .expect(200);
    await w
      .http()
      .put(`/api/v1/merchant/stores/${w.shop.storeId}/later-orders`)
      .set(w.shop.owner)
      .send({ enabled: true })
      .expect(200);
    // Cash for later needs a completed order (D-111).
    const customer = await w.world.customer();
    const { orderId } = await w.order.placeOrder(w.shop, w.productId, { customer });
    await w.withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(`UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1`, [
        orderId,
      ]);
      await db.query('COMMIT');
    });
    const { addressId } = await w.quoteOnline(customer);
    const windows = await w
      .http()
      .get(`/api/v1/checkout/windows?storeId=${w.shop.storeId}`)
      .set(customer.auth)
      .expect(200);
    const windowStartsAt = (windows.body.data.windows as { startsAt: string }[])[2]!.startsAt;
    const quoted = (body: object) =>
      w.http().post('/api/v1/checkout/quote').set(customer.auth).send(body);

    const now = await quoted({ addressId, paymentMethod: 'CASH' }).expect(201);
    expect(now.body.data.onlineAvailable).toBe(true);
    const later = await quoted({ addressId, paymentMethod: 'CASH', windowStartsAt }).expect(201);
    expect(later.body.data.onlineAvailable).toBe(false);
    const read = await w
      .http()
      .get(`/api/v1/checkout/quotes/${later.body.data.quoteId}`)
      .set(customer.auth)
      .expect(200);
    expect(read.body.data.onlineAvailable).toBe(false);
    const online = await quoted({ addressId, paymentMethod: 'ONLINE', windowStartsAt });
    const placed = await w
      .http()
      .post('/api/v1/orders')
      .set(customer.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ quoteId: later.body.data.quoteId, addressId, paymentMethod: 'ONLINE' });
    for (const res of [online, placed]) {
      expect([res.status, res.body.error?.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    }
  });

  it('sends the customer back to a page that never claims a payment', async () => {
    const { orderId } = await w.placeOnline();
    const page = (result: string) =>
      w
        .http()
        .get(`/api/v1/payments/return/orders/${orderId}/payment?result=${result}`)
        .expect(200)
        .expect('content-type', /text\/html/);
    const success = await page('success');
    expect(success.text).toContain('Go back to the app');
    expect((await page('cancelled')).text).toBe(success.text);
    expect(success.text).not.toContain(orderId);
    expect(success.headers['content-security-policy']).toContain("default-src 'none'");
    expect((await w.prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe(
      'AWAITING_PAYMENT',
    );
  });

  it("hides another customer's order (404) on both routes", async () => {
    const { orderId, customer } = await w.placeOnline();
    const other = await w.world.customer();
    await w.checkout(other, orderId).expect(404);
    await w.http().get(`/api/v1/orders/${orderId}/payment`).set(other.auth).expect(404);
    await w.http().get(`/api/v1/orders/${orderId}/payment`).expect(401);
    await w.checkout(customer, orderId).expect(200);
    await w.http().get(`/api/v1/orders/${orderId}/payment`).set(customer.auth).expect(200);
  });
});
