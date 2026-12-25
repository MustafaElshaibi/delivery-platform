import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import type { Auth } from '../helpers/marketplace.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import {
  OnlinePaymentsService,
  PaymentDeadlineService,
} from '../../src/modules/payments/payments.public.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { RefundPostingsService } from '../../src/modules/payments/application/refund-postings.service.js';

/**
 * S6 (docs/payment-lifecycle.md §10): online orders end to end. Cancellation by every actor, D-015
 * amendments with their refund, completion, and late captures, against real PostgreSQL with the
 * fake sandbox provider. Every row asserts the money: what was refunded and what is left in the
 * customer's prepayments.
 */
describe('Online orders end to end (real API + PostgreSQL, fake sandbox provider)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  let deadlines: PaymentDeadlineService;
  let lifecycle: OrderLifecycle;
  let execution: RefundExecutionService;
  let support: Auth;
  let financeA: Auth;
  /** Missing-item amendments exist for grocery stores only (D-015), with tracked stock. */
  let grocery: { storeId: string; owner: Auth; productId: string };
  const key = () => `k-${randomUUID()}`;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    deadlines = app.get(PaymentDeadlineService);
    lifecycle = app.get(OrderLifecycle);
    execution = app.get(RefundExecutionService);
    support = await w.world.staff('SUPPORT');
    financeA = await w.world.staff('FINANCE');
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
    const store = await w.world.merchantWithStore(w.ops, w.geo, { kind: 'GROCERY' });
    const category = await w
      .http()
      .post(`/api/v1/merchant/stores/${store.storeId}/categories`)
      .set(store.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    const product = await w
      .http()
      .post(`/api/v1/merchant/stores/${store.storeId}/products`)
      .set(store.owner)
      .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
      .expect(201);
    const stock = await w
      .http()
      .get(`/api/v1/merchant/stores/${store.storeId}/inventory`)
      .set(store.owner)
      .expect(200);
    await w
      .http()
      .post(
        `/api/v1/merchant/stores/${store.storeId}/inventory/${stock.body.data[0].itemId}/adjust`,
      )
      .set(store.owner)
      .send({ onHand: 500, reason: 'Delivery received' })
      .expect(201);
    grocery = { storeId: store.storeId, owner: store.owner, productId: product.body.data.id };
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  // ── fixtures ────────────────────────────────────────────────────────────────

  type Paid = Awaited<ReturnType<typeof paid>>;
  type OpenState = 'PENDING' | 'REQUIRES_ACTION' | 'UNKNOWN';

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
  const paymentOf = (orderId: string) =>
    w.prisma.payment.findFirstOrThrow({ where: { orderId, method: 'ONLINE' } });
  const orderOf = (orderId: string) => w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const refundsOf = (orderId: string) =>
    w.prisma.refund.findMany({ where: { orderId }, orderBy: { createdAt: 'asc' } });
  const openCases = async (orderId: string) =>
    (
      await w.prisma.paymentReconciliationCase.findMany({
        where: { payment: { orderId }, status: { not: 'RESOLVED' } },
      })
    )
      .map((c) => c.kind)
      .sort();
  /** Credit balance of the order's prepayment: what was captured and neither earned nor owed back. */
  async function prepayment(orderId: string): Promise<bigint> {
    const entries = await w.prisma.ledgerEntry.findMany({
      where: {
        account: { code: 'customer_prepayments' },
        transaction: { metadata: { path: ['orderId'], equals: orderId } },
      },
    });
    return entries.reduce(
      (sum, e) => sum + (e.direction === 'CREDIT' ? e.amountMinor : -e.amountMinor),
      0n,
    );
  }
  const statusFor = async (customer: { auth: Auth }, orderId: string) =>
    (await w.http().get(`/api/v1/orders/${orderId}`).set(customer.auth).expect(200)).body.data
      .customerStatus as string;

  /** An ONLINE order waiting for payment with the obligation in one of its open states. */
  async function open(state: OpenState) {
    const { orderId, customer } = await w.placeOnline();
    if (state === 'REQUIRES_ACTION') await w.checkout(customer, orderId).expect(200);
    if (state === 'UNKNOWN') {
      w.fake.setDefaultScenario('session-create-timeout');
      await w.checkout(customer, orderId);
      w.fake.setDefaultScenario('session');
      expect((await attemptOf(orderId)).status).toBe('UNKNOWN');
    }
    return { orderId, customer };
  }

  /** A paid order (PLACED, CAPTURED) for `quantity` units. */
  async function paid(quantity = 1, missingItemsPolicy = 'REMOVE_AND_CONTINUE') {
    const { orderId, customer } = await w.placeOnline(undefined, {
      quantity,
      missingItemsPolicy,
      store: grocery,
    });
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await online.syncAttempt(attempt.id, 'SYSTEM');
    const item = await w.prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    const captured = (await attemptOf(orderId)).capturedMinor;
    expect((await orderOf(orderId)).status).toBe('PLACED');
    return { orderId, customer, attemptId: attempt.id, itemId: item.id, captured };
  }

  const merchant = (orderId: string, action: string, body: object = {}) =>
    w.order.merchant(grocery.owner, orderId, action, body);
  const restaurant = (orderId: string, action: string, body: object = {}) =>
    w.order.merchant(w.shop.owner, orderId, action, body);
  const unavailable = (p: Paid, quantity: number) =>
    merchant(p.orderId, 'unavailable-items', {
      items: [{ orderItemId: p.itemId, unavailableQuantity: quantity }],
    });
  async function advance(orderId: string, to: 'ACCEPTED' | 'PREPARING' | 'READY') {
    for (const step of ['accept', 'start-preparing', 'ready']) {
      await merchant(orderId, step).expect(200);
      if ({ accept: 'ACCEPTED', 'start-preparing': 'PREPARING', ready: 'READY' }[step] === to)
        return;
    }
  }
  const complete = (orderId: string) =>
    w.prisma.$transaction((tx) =>
      app.get(OrderFulfilmentAdapter).complete(tx, orderId, null, 'PLATFORM'),
    );

  it('an online order has no cash to answer about and takes no pays-with (T-PAY-CASH-005)', async () => {
    const p = await paid();
    const view = await w.http().get(`/api/v1/orders/${p.orderId}`).set(p.customer.auth).expect(200);
    expect(view.body.data).toMatchObject({ cashCheck: null, customerPaysWithMinor: null });
    const res = await w
      .http()
      .post(`/api/v1/orders/${p.orderId}/cash-answer`)
      .set(p.customer.auth)
      .set('Idempotency-Key', key())
      .send({ answer: 'CORRECT', recordedMinor: '0' });
    expect([res.status, res.body.error.code]).toEqual([409, 'CASH_ANSWER_NOT_AVAILABLE']);
    const { c, addressId, quote } = await w.quoteOnline();
    const placed = await w
      .http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({
        quoteId: quote.body.data.quoteId,
        addressId,
        paymentMethod: 'ONLINE',
        customerPaysWithMinor: '100000000',
      });
    expect([placed.status, placed.body.error.code]).toEqual([422, 'PAYS_WITH_NOT_CASH']);
  });

  const customerCancel = (c: { auth: Auth }, orderId: string) =>
    w
      .http()
      .post(`/api/v1/orders/${orderId}/cancel`)
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({});
  const staffCancel = (orderId: string, auth: Auth = support) =>
    w
      .http()
      .post(`/api/v1/admin/orders/${orderId}/cancel`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send({ reasonCode: 'OTHER', note: 'Support call', inventory: 'RELEASE' });
  const consequenceOf = async (orderId: string) =>
    (await w.prisma.orderCancellation.findUniqueOrThrow({ where: { orderId } })).paymentConsequence;

  /** The payment window and its grace are over: the deadline job closes the order. */
  async function paymentDeadlinePasses(orderId: string) {
    await w.ageWindow(orderId, 3600);
    await deadlines.runDeadline(orderId);
  }
  /** The acceptance window is over: the D-006 expiry job closes the order. */
  async function acceptancePasses(orderId: string) {
    await w.withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(
        `UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = $1`,
        [orderId],
      );
      await db.query('COMMIT');
    });
    expect(await lifecycle.expireOne(orderId)).toBe(true);
  }

  /** A provider capture arriving after the order closed: refunded, the order untouched. */
  async function lateCapture(orderId: string) {
    const before = await orderOf(orderId);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await online.syncAttempt(attempt.id, 'SYSTEM');
    await online.syncAttempt(attempt.id, 'SYSTEM');
    const after = await orderOf(orderId);
    expect([after.status, after.version]).toEqual([before.status, before.version]);
    const settled = await attemptOf(orderId);
    expect(settled.captureRole).toBe('UNAPPLIED');
    const refunds = await refundsOf(orderId);
    expect(refunds.map((r) => [r.triggerKey, r.amountMinor])).toEqual([
      [`unapplied:${attempt.id}`, settled.capturedMinor],
    ]);
    expect(await prepayment(orderId)).toBe(0n);
  }

  /** The one closing refund of a captured order: everything still owed back, never twice. */
  async function expectClosed(p: Paid, reason: string, earlier: bigint = 0n) {
    const refunds = await refundsOf(p.orderId);
    const closing = refunds.filter((r) => r.triggerKey === `order-closed:${p.orderId}`);
    expect(closing.map((r) => [r.amountMinor, r.reasonCode])).toEqual([
      [p.captured - earlier, reason],
    ]);
    expect(refunds.reduce((n, r) => n + r.amountMinor, 0n)).toBe(p.captured);
    expect((await attemptOf(p.orderId)).refundReservedMinor).toBe(p.captured);
    expect(await prepayment(p.orderId)).toBe(0n);
    expect(await openCases(p.orderId)).toEqual([]);
    expect((await paymentOf(p.orderId)).status).toBe('CAPTURED');
    expect(await statusFor(p.customer, p.orderId)).toBe('CANCELLED_REFUND_PENDING');
  }

  // ── the matrix ──────────────────────────────────────────────────────────────

  describe('AWAITING_PAYMENT: nothing captured, nothing refunded', () => {
    const openStates: OpenState[] = ['PENDING', 'REQUIRES_ACTION', 'UNKNOWN'];
    it.each(openStates)('customer cancels (%s)', async (state) => {
      const { orderId, customer } = await open(state);
      await customerCancel(customer, orderId).expect(200);
      expect((await paymentOf(orderId)).status).toBe('VOIDED');
      expect(await refundsOf(orderId)).toEqual([]);
      expect(await openCases(orderId)).toEqual(
        state === 'UNKNOWN' ? ['ATTEMPT_CREATE_UNKNOWN'] : [],
      );
      expect(await statusFor(customer, orderId)).toBe('CANCELLED');
      if (state === 'REQUIRES_ACTION') await lateCapture(orderId);
    });

    it.each(openStates)('the payment deadline passes (%s)', async (state) => {
      const { orderId, customer } = await open(state);
      await paymentDeadlinePasses(orderId);
      expect((await orderOf(orderId)).status).toBe('CANCELLED');
      expect((await paymentOf(orderId)).status).toBe('EXPIRED');
      expect(await refundsOf(orderId)).toEqual([]);
      expect(await statusFor(customer, orderId)).toBe('CANCELLED');
      if (state === 'REQUIRES_ACTION') await lateCapture(orderId);
    });

    it.each([
      ['PENDING', 'ONLINE_VOIDED'],
      ['REQUIRES_ACTION', 'ONLINE_VOIDED'],
      ['UNKNOWN', 'ONLINE_PENDING_RECONCILIATION'],
    ] as const)('staff cancels (%s) and records %s', async (state, consequence) => {
      const { orderId } = await open(state);
      await staffCancel(orderId).expect(200);
      expect((await paymentOf(orderId)).status).toBe('VOIDED');
      expect(await consequenceOf(orderId)).toBe(consequence);
      expect(await refundsOf(orderId)).toEqual([]);
      if (state === 'REQUIRES_ACTION') await lateCapture(orderId);
    });

    it('the merchant cannot act on an unpaid order', async () => {
      const { orderId } = await open('PENDING');
      await restaurant(orderId, 'reject', { reasonCode: 'TOO_BUSY' }).expect(409);
      expect((await orderOf(orderId)).status).toBe('AWAITING_PAYMENT');
    });
  });

  describe('PLACED, captured: one automatic refund of everything still owed', () => {
    it('customer cancels', async () => {
      const p = await paid();
      await customerCancel(p.customer, p.orderId).expect(200);
      await expectClosed(p, 'ORDER_CANCELLED');
    });

    it('merchant rejects', async () => {
      const p = await paid();
      await merchant(p.orderId, 'reject', { reasonCode: 'TOO_BUSY' }).expect(200);
      await expectClosed(p, 'ORDER_REJECTED');
    });

    it('acceptance expires', async () => {
      const p = await paid();
      await acceptancePasses(p.orderId);
      await expectClosed(p, 'ORDER_EXPIRED');
    });

    it('staff cancels, and the record says a refund was requested', async () => {
      const p = await paid();
      await staffCancel(p.orderId).expect(200);
      await expectClosed(p, 'STAFF_CANCELLATION');
      expect(await consequenceOf(p.orderId)).toBe('ONLINE_REFUND_REQUESTED');
      const view = await w.http().get(`/api/v1/admin/orders/${p.orderId}`).set(support).expect(200);
      expect(view.body.data.cancellation.paymentConsequence).toBe('ONLINE_REFUND_REQUESTED');
      expect(view.body.data.customerStatus).toBe('CANCELLED_REFUND_PENDING');
    });

    it('the status follows the refund to SUCCEEDED, and a late redelivery changes nothing', async () => {
      const p = await paid();
      await customerCancel(p.customer, p.orderId).expect(200);
      const [refund] = await refundsOf(p.orderId);
      expect(await execution.execute(refund!.id)).toBe('EXECUTED');
      expect(await statusFor(p.customer, p.orderId)).toBe('CANCELLED_REFUND_SUCCEEDED');
      const list = await w.http().get('/api/v1/orders').set(p.customer.auth).expect(200);
      expect(list.body.data.find((o: { id: string }) => o.id === p.orderId).customerStatus).toBe(
        'CANCELLED_REFUND_SUCCEEDED',
      );
      await online.syncAttempt(p.attemptId, 'SYSTEM');
      expect(await refundsOf(p.orderId)).toHaveLength(1);
      expect((await orderOf(p.orderId)).status).toBe('CANCELLED');
    });
  });

  describe('PLACED after a revision: the close refunds only the rest', () => {
    const closers: [string, string, (p: Paid) => Promise<unknown>][] = [
      ['customer cancels', 'ORDER_CANCELLED', (p) => customerCancel(p.customer, p.orderId)],
      [
        'merchant rejects',
        'ORDER_REJECTED',
        (p) => merchant(p.orderId, 'reject', { reasonCode: 'TOO_BUSY' }),
      ],
      ['acceptance expires', 'ORDER_EXPIRED', (p) => acceptancePasses(p.orderId)],
      ['staff cancels', 'STAFF_CANCELLATION', (p) => staffCancel(p.orderId)],
    ];
    it.each(closers)('%s', async (_name, reason, close) => {
      const p = await paid(2);
      await unavailable(p, 1).expect(200);
      const [revision] = await refundsOf(p.orderId);
      await close(p);
      await expectClosed(p, reason, revision!.amountMinor);
    });
  });

  describe('after acceptance only staff can cancel', () => {
    it.each(['ACCEPTED', 'PREPARING', 'READY'] as const)(
      '%s: customer and merchant are refused, staff refunds everything',
      async (state) => {
        const p = await paid();
        await advance(p.orderId, state);
        const byCustomer = await customerCancel(p.customer, p.orderId);
        expect([403, 409]).toContain(byCustomer.status);
        const byMerchant = await merchant(p.orderId, 'reject', { reasonCode: 'TOO_BUSY' });
        expect(byMerchant.status).toBe(409);
        expect(await refundsOf(p.orderId)).toEqual([]);
        await staffCancel(p.orderId).expect(200);
        await expectClosed(p, 'STAFF_CANCELLATION');
        expect(await consequenceOf(p.orderId)).toBe('ONLINE_REFUND_REQUESTED');
      },
    );

    it('READY after a revision: staff refunds only what is left', async () => {
      const p = await paid(2);
      await unavailable(p, 1).expect(200);
      const [revision] = await refundsOf(p.orderId);
      await advance(p.orderId, 'READY');
      await staffCancel(p.orderId).expect(200);
      await expectClosed(p, 'STAFF_CANCELLATION', revision!.amountMinor);
    });

    it('authorization: customers, merchants and finance cannot use the staff route', async () => {
      const p = await paid();
      for (const auth of [p.customer.auth, grocery.owner, financeA]) {
        await staffCancel(p.orderId, auth).expect(403);
      }
      const other = await w.world.customer();
      await customerCancel(other, p.orderId).expect(404);
      await w.http().get(`/api/v1/orders/${p.orderId}`).set(other.auth).expect(404);
      // The owner of another store can neither revise (which would refund) nor reject.
      const items = [{ orderItemId: p.itemId, unavailableQuantity: 1 }];
      expect([403, 404]).toContain(
        (await restaurant(p.orderId, 'unavailable-items', { items })).status,
      );
      expect([403, 404]).toContain(
        (await restaurant(p.orderId, 'reject', { reasonCode: 'TOO_BUSY' })).status,
      );
      expect((await orderOf(p.orderId)).status).toBe('PLACED');
      expect(await refundsOf(p.orderId)).toEqual([]);
    });
  });

  describe('FULFILLMENT_FAILED (D-009): no automatic refund, a per-incident decision', () => {
    it('keeps the money and accepts a manual proposal', async () => {
      const p = await paid();
      await advance(p.orderId, 'READY');
      await w.prisma.$transaction((tx) =>
        app.get(OrderFulfilmentAdapter).fail(tx, p.orderId, 'CUSTOMER_UNREACHABLE', null),
      );
      expect((await orderOf(p.orderId)).status).toBe('FULFILLMENT_FAILED');
      expect(await refundsOf(p.orderId)).toEqual([]);
      expect(await openCases(p.orderId)).toEqual([]);
      expect((await paymentOf(p.orderId)).status).toBe('CAPTURED');
      expect(await prepayment(p.orderId)).toBe(p.captured);
      expect(await statusFor(p.customer, p.orderId)).toBe('DELIVERY_FAILED');
      await w
        .http()
        .post(`/api/v1/admin/orders/${p.orderId}/refund-requests`)
        .set(support)
        .set('Idempotency-Key', key())
        .send({ amountMinor: '100', reasonCode: 'FULFILMENT_FAILED', note: 'Not delivered' })
        .expect(201);
    });
  });

  // ── amendments ──────────────────────────────────────────────────────────────

  describe('D-015 amendments on a paid order', () => {
    it('refunds exactly the payable difference, once, with the revision (P8a)', async () => {
      const p = await paid(2);
      const idem = key();
      const send = () =>
        w
          .http()
          .post(`/api/v1/merchant/orders/${p.orderId}/unavailable-items`)
          .set(grocery.owner)
          .set('Idempotency-Key', idem)
          .send({ items: [{ orderItemId: p.itemId, unavailableQuantity: 1 }] });
      await send().expect(200);
      await send().expect(200);
      const revision = await w.prisma.orderRevision.findFirstOrThrow({
        where: { orderId: p.orderId },
      });
      expect(revision.cashRoundingMinor).toBe(0n);
      expect(revision.payableMinor).toBe(revision.exactPayableMinor);
      const refunds = await refundsOf(p.orderId);
      expect(refunds.map((r) => [r.triggerKey, r.amountMinor, r.reasonCode])).toEqual([
        [`revision:${revision.id}`, p.captured - revision.payableMinor, 'AMENDMENT_REDUCTION'],
      ]);
      expect(await prepayment(p.orderId)).toBe(revision.payableMinor);
      expect((await paymentOf(p.orderId)).expectedMinor).toBe(p.captured);
    });

    it('a cancel outcome (nothing remains) refunds everything through the close', async () => {
      const p = await paid();
      await unavailable(p, 1).expect(200);
      await expectClosed(p, 'ORDER_CANCELLED');
    });

    it('a refund that cannot be booked rolls the whole revision back', async () => {
      const p = await paid(2);
      const before = await orderOf(p.orderId);
      const reserved = async () =>
        (await w.prisma.inventoryItem.findFirstOrThrow({ where: { productId: grocery.productId } }))
          .reserved;
      const reservedBefore = await reserved();
      const postings = app.get(RefundPostingsService);
      const original = postings.liability;
      postings.liability = () => Promise.reject(new Error('LEDGER_DOWN'));
      try {
        await unavailable(p, 1).expect(500);
      } finally {
        postings.liability = original;
      }
      expect((await orderOf(p.orderId)).version).toBe(before.version);
      expect(await reserved()).toBe(reservedBefore);
      expect(await w.prisma.orderRevision.count({ where: { orderId: p.orderId } })).toBe(0);
      expect(await refundsOf(p.orderId)).toEqual([]);
      expect((await attemptOf(p.orderId)).refundReservedMinor).toBe(0n);
      expect(await prepayment(p.orderId)).toBe(p.captured);
      await unavailable(p, 1).expect(200);
      expect(await refundsOf(p.orderId)).toHaveLength(1);
    });

    it('an approval racing a customer cancel never refunds more than was paid', async () => {
      const path = `/api/v1/admin/policies/ordering.amendments/scopes/MARKET?subjectId=${w.geo.marketId}`;
      const view = await w.http().get(path).set(w.ops).expect(200);
      await w
        .http()
        .put(path)
        .set(w.ops)
        .send({
          value: { responseSeconds: 60, onExpiry: 'CANCEL' },
          reason: 'Integration test setting',
          expectedRevision: view.body.data.revision,
        })
        .expect(200);
      for (let round = 0; round < 3; round += 1) {
        const p = await paid(2, 'ASK_ME');
        await unavailable(p, 1).expect(200);
        expect(await refundsOf(p.orderId)).toEqual([]); // asking moves no money
        const [approval, cancelled] = await Promise.all([
          w
            .http()
            .post(`/api/v1/orders/${p.orderId}/amendment/approve`)
            .set(p.customer.auth)
            .set('Idempotency-Key', key())
            .send({}),
          customerCancel(p.customer, p.orderId),
        ]);
        expect(cancelled.status).toBe(200);
        expect([200, 409]).toContain(approval.status);
        const refunds = await refundsOf(p.orderId);
        expect(refunds).toHaveLength(approval.status === 200 ? 2 : 1);
        expect(refunds.reduce((n, r) => n + r.amountMinor, 0n)).toBe(p.captured);
        expect(await prepayment(p.orderId)).toBe(0n);
        expect(await openCases(p.orderId)).toEqual([]);
        expect((await orderOf(p.orderId)).status).toBe('CANCELLED');
      }
    });
  });

  // ── completion and failed revision refunds ──────────────────────────────────

  describe('completion after a revision (P8b)', () => {
    it.each(['REQUESTED', 'PROCESSING', 'SUCCEEDED', 'FAILED'] as const)(
      'the revision refund is %s: the completion nets the prepayment to zero',
      async (state) => {
        const p = await paid(2);
        await unavailable(p, 1).expect(200);
        const [refund] = await refundsOf(p.orderId);
        if (state !== 'REQUESTED') {
          w.fake.setRefundScenario(
            refund!.id,
            state === 'PROCESSING' ? 'pending' : state === 'FAILED' ? 'fail' : 'success',
          );
          await execution.execute(refund!.id);
          expect((await refundsOf(p.orderId))[0]!.status).toBe(state);
        }
        await advance(p.orderId, 'READY');
        await complete(p.orderId);
        const revision = await w.prisma.orderRevision.findFirstOrThrow({
          where: { orderId: p.orderId },
        });
        const posted = await w.prisma.ledgerTransaction.findFirstOrThrow({
          where: { sourceId: (await paymentOf(p.orderId)).id, kind: 'online.order_completed' },
          include: { entries: { include: { account: true } } },
        });
        expect(
          posted.entries.find((e) => e.account.code === 'customer_prepayments')!.amountMinor,
        ).toBe(revision.payableMinor);
        expect(await prepayment(p.orderId)).toBe(0n);
      },
    );

    it('completes an unrevised online order', async () => {
      const p = await paid();
      await advance(p.orderId, 'READY');
      await complete(p.orderId);
      expect((await orderOf(p.orderId)).status).toBe('COMPLETED');
      expect(await prepayment(p.orderId)).toBe(0n);
      expect(await refundsOf(p.orderId)).toEqual([]);
    });
  });

  describe('a FAILED revision refund, then a cancellation', () => {
    it('does not book the failed amount twice, and only its retry can pay it', async () => {
      const p = await paid(2);
      await unavailable(p, 1).expect(200);
      const [failed] = await refundsOf(p.orderId);
      w.fake.setRefundScenario(failed!.id, 'fail');
      await execution.execute(failed!.id);
      await staffCancel(p.orderId).expect(200);

      const refunds = await refundsOf(p.orderId);
      const closing = refunds.find((r) => r.triggerKey === `order-closed:${p.orderId}`)!;
      expect(closing.amountMinor).toBe(p.captured - failed!.amountMinor);
      expect(await prepayment(p.orderId)).toBe(0n); // never negative
      expect((await attemptOf(p.orderId)).refundReservedMinor).toBe(closing.amountMinor);
      expect(await statusFor(p.customer, p.orderId)).toBe('CANCELLED_REFUND_FAILED');

      // A fresh (non-superseding) proposal for the freed reserve would book the liability again.
      const amountMinor = failed!.amountMinor.toString();
      const propose = (over: object = {}) =>
        w
          .http()
          .post(`/api/v1/admin/orders/${p.orderId}/refund-requests`)
          .set(support)
          .set('Idempotency-Key', key())
          .send({ amountMinor, reasonCode: 'OTHER', note: 'Retry the refund', ...over });
      const approve = (id: string, version: number) =>
        w
          .http()
          .post(`/api/v1/admin/refund-requests/${id}/approve`)
          .set(financeA)
          .set('Idempotency-Key', key())
          .send({ expectedVersion: version });
      const fresh = await propose().expect(201);
      const refused = await approve(fresh.body.data.id, fresh.body.data.version);
      expect([refused.status, refused.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
      expect(await refundsOf(p.orderId)).toHaveLength(2);
      const retry = await propose({ supersedesRefundId: failed!.id }).expect(201);
      await approve(retry.body.data.id, retry.body.data.version).expect(200);
      expect(await prepayment(p.orderId)).toBe(0n);
      expect((await attemptOf(p.orderId)).refundReservedMinor).toBe(p.captured);
    });
  });
});
