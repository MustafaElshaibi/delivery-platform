import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import type { Auth } from '../helpers/marketplace.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { RefundsService } from '../../src/modules/payments/application/refunds.service.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { RefundBackfillService } from '../../src/modules/payments/application/refund-backfill.service.js';
import { RefundRequestsService } from '../../src/modules/payments/application/refund-requests.service.js';

/**
 * T-PAYMENT-004 (S4): refunds against real PostgreSQL with the fake sandbox provider. Every money
 * movement here comes from provider evidence; the provider is called outside any transaction.
 */
describe('Online refunds (real API + PostgreSQL, fake sandbox provider)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  let lifecycle: OrderLifecycle;
  let refunds: RefundsService;
  let execution: RefundExecutionService;
  let backfill: RefundBackfillService;
  let requests: RefundRequestsService;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    lifecycle = app.get(OrderLifecycle);
    refunds = app.get(RefundsService);
    execution = app.get(RefundExecutionService);
    backfill = app.get(RefundBackfillService);
    requests = app.get(RefundRequestsService);
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
  });

  afterAll(async () => {
    execution.afterProviderCall = undefined;
    w.fake.refundAmbiguous = false;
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
  const refundsOf = (orderId: string) =>
    w.prisma.refund.findMany({
      where: { payment: { orderId } },
      orderBy: { createdAt: 'asc' },
    });
  const casesOf = (paymentId: string, kind?: string) =>
    w.prisma.paymentReconciliationCase.findMany({
      where: { paymentId, ...(kind ? { kind } : {}), status: { not: 'RESOLVED' } },
    });
  const kindsFor = async (ids: string[]) =>
    (
      await w.prisma.ledgerTransaction.findMany({
        where: { sourceId: { in: ids } },
        select: { kind: true },
      })
    )
      .map((t) => t.kind)
      .sort();
  const sync = (attemptId: string) => online.syncAttempt(attemptId, 'SYSTEM');

  /** An ONLINE order paid in full (PLACED, CAPTURED). */
  async function paidOrder() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await sync(attempt.id);
    return { orderId, customer, attemptId: attempt.id };
  }
  const reject = (orderId: string) =>
    w.prisma.$transaction((tx) =>
      lifecycle.apply(tx, {
        orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
  /** A paid order whose automatic refund exists (REQUESTED). */
  async function rejectedOrder() {
    const paid = await paidOrder();
    await reject(paid.orderId);
    const [refund] = await refundsOf(paid.orderId);
    return { ...paid, refund: refund! };
  }
  async function completedOrder() {
    const paid = await paidOrder();
    const actor = { type: 'MERCHANT' as const, id: null };
    for (const to of ['ACCEPTED', 'PREPARING', 'READY'] as const) {
      await w.prisma.$transaction((tx) =>
        lifecycle.apply(tx, { orderId: paid.orderId, to, actor }),
      );
    }
    const adapter = app.get(OrderFulfilmentAdapter);
    await w.prisma.$transaction((tx) => adapter.complete(tx, paid.orderId, null, 'PLATFORM'));
    return paid;
  }

  describe('automatic refunds', () => {
    it('refunds a captured order that closes: one refund, P4 once, P5 only after the provider confirms', async () => {
      const { orderId, attemptId, refund } = await rejectedOrder();
      expect(refund).toMatchObject({
        status: 'REQUESTED',
        origin: 'AUTOMATIC',
        liability: 'PREPAYMENT',
        triggerKey: `order-closed:${orderId}`,
        rootRefundId: refund.id,
      });
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect(refund.amountMinor).toBe(attempt.capturedMinor);
      expect(attempt.refundReservedMinor).toBe(attempt.capturedMinor);
      expect(attempt.refundedMinor).toBe(0n);
      expect(await kindsFor([refund.id])).toEqual(['refund.liability']); // nothing disbursed before evidence
      const liability = await w.prisma.ledgerTransaction.count({
        where: { sourceId: refund.id, kind: 'refund.liability' },
      });
      expect(liability).toBe(1);

      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      const done = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(done.status).toBe('SUCCEEDED');
      expect(done.providerRefundRef).toBe(`fake-re:${refund.id}`);
      const after = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect([after.refundedMinor, after.refundReservedMinor]).toEqual([
        attempt.capturedMinor,
        attempt.capturedMinor,
      ]);
      expect((await kindsFor([refund.id])).sort()).toEqual([
        'refund.disbursed',
        'refund.liability',
      ]);
      // A redelivered `refund.requested` is a no-op: no second provider call, no second posting.
      expect(await execution.execute(refund.id)).toBe('SKIPPED');
      expect(w.fake.providerRefunds().filter((r) => r.refundId === refund.id)).toHaveLength(1);
      expect(await kindsFor([refund.id])).toHaveLength(2);
    });

    it('is created once per cause even when the order closes twice', async () => {
      const { orderId, refund } = await rejectedOrder();
      const payment = await paymentOf(orderId);
      await w.prisma.$transaction((tx) =>
        refunds.refundOnOrderClosed(tx, payment, { to: 'REJECTED', reasonCode: 'STORE_BUSY' }),
      );
      expect(await refundsOf(orderId)).toHaveLength(1);
      expect((await refundsOf(orderId))[0]!.id).toBe(refund.id);
    });

    it('leaves a pending provider refund PROCESSING until the provider confirms it', async () => {
      const { refund, attemptId } = await rejectedOrder();
      w.fake.setRefundScenario(refund.id, 'pending');
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'PROCESSING',
      );
      expect(await kindsFor([refund.id])).toEqual(['refund.liability']);
      w.fake.settleRefund(`fake-re:${refund.id}`, 'SUCCEEDED');
      await execution.syncRefund(refund.id);
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'SUCCEEDED',
      );
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect(attempt.refundedMinor).toBe(attempt.capturedMinor);
    });

    it('a provider timeout keeps the money reserved, never guesses, and never creates a second refund', async () => {
      const { refund, attemptId } = await rejectedOrder();
      w.fake.setRefundScenario(refund.id, 'timeout-after-create');
      await execution.execute(refund.id);
      const row = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(['PROCESSING', 'UNKNOWN']).toContain(row.status);
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect(attempt.refundReservedMinor).toBe(attempt.capturedMinor); // still reserved
      expect(attempt.refundedMinor).toBe(0n);
      // Reading the provider (never re-creating) finds the refund that was created.
      await execution.syncRefund(refund.id);
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'SUCCEEDED',
      );
      expect(w.fake.providerRefunds().filter((r) => r.refundId === refund.id)).toHaveLength(1);
    });

    it('recovers a crash between the provider call and its result without a second refund', async () => {
      const { refund, attemptId } = await rejectedOrder();
      execution.afterProviderCall = async () => {
        throw new Error('CRASH_AFTER_PROVIDER_CALL');
      };
      await expect(execution.execute(refund.id)).rejects.toThrow('CRASH_AFTER_PROVIDER_CALL');
      execution.afterProviderCall = undefined;
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'PROCESSING',
      );
      // The redelivery continues with the same provider key: the provider still holds ONE refund.
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'SUCCEEDED',
      );
      expect(w.fake.providerRefunds().filter((r) => r.refundId === refund.id)).toHaveLength(1);
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect(attempt.refundedMinor).toBe(attempt.capturedMinor);
    });

    it('a definitive failure releases the reserve and opens a case; a later success is a conflict, not money', async () => {
      const { orderId, refund, attemptId } = await rejectedOrder();
      w.fake.setRefundScenario(refund.id, 'fail');
      await execution.execute(refund.id);
      const failed = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(failed.status).toBe('FAILED');
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect([attempt.refundReservedMinor, attempt.refundedMinor]).toEqual([0n, 0n]);
      const payment = await paymentOf(orderId);
      expect((await casesOf(payment.id, 'REFUND_FAILED')).length).toBe(1);

      // The provider later reports success for the same refund: evidence of a conflict.
      const result = await w.prisma.$transaction((tx) =>
        refunds.applyObservation(tx, refund.id, {
          kind: 'SUCCEEDED',
          source: 'WEBHOOK',
          providerEventId: `evt_${randomUUID()}`,
          providerRefundRef: `fake-re:${refund.id}`,
        }),
      );
      expect(result.outcome).toBe('ANOMALY');
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'FAILED',
      );
      expect((await casesOf(payment.id, 'STATE_CONFLICT')).length).toBe(1);
      expect((await kindsFor([refund.id])).includes('refund.disbursed')).toBe(false);
    });
  });

  describe('open review case on the attempt', () => {
    it('holds a new refund, refuses manual approval, and executes once after the case is resolved', async () => {
      const { orderId, refund, attemptId } = await rejectedOrder();
      w.fake.setRefundScenario(refund.id, 'fail');
      await execution.execute(refund.id);
      await w.prisma.$transaction((tx) =>
        refunds.applyObservation(tx, refund.id, {
          kind: 'SUCCEEDED',
          source: 'WEBHOOK',
          providerEventId: `evt_${randomUUID()}`,
          providerRefundRef: `fake-re:${refund.id}`,
        }),
      );
      const payment = await paymentOf(orderId);
      const [conflict] = await casesOf(payment.id, 'STATE_CONFLICT');
      expect(conflict).toBeDefined();
      // A manual approval on the attempt is refused while the case is open.
      const support = await w.world.staff('SUPPORT');
      const financeB = await w.world.staff('FINANCE');
      const p = await w
        .http()
        .post(`/api/v1/admin/orders/${orderId}/refund-requests`)
        .set(support)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ amountMinor: '100', reasonCode: 'GOODWILL', note: 'Customer complaint' })
        .expect(201);
      const refused = await w
        .http()
        .post(`/api/v1/admin/refund-requests/${p.body.data.id}/approve`)
        .set(financeB)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ expectedVersion: p.body.data.version });
      expect([refused.status, refused.body.error.code]).toEqual([
        409,
        'REFUND_ATTEMPT_UNDER_REVIEW',
      ]);
      // A retry of the failed refund (superseding it, so no second liability, D-031) takes the
      // released headroom (the whole of it: a retry has the same amount) ...
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      const second = await w.prisma.$transaction(async (tx) => {
        const chain = await refunds.lockChainForAttempt(tx, attemptId);
        return refunds.createRefund(tx, chain, {
          amountMinor: attempt.capturedMinor,
          origin: 'AUTOMATIC',
          reasonCode: 'ORDER_REJECTED',
          liability: 'PREPAYMENT',
          triggerKey: `test-held:${randomUUID()}`,
          supersedes: { id: refund.id, rootRefundId: refund.id },
          actor: { type: 'SYSTEM' },
          source: 'SYSTEM',
        });
      });
      // ... but it is HELD: no provider call while the review case is open.
      const before = w.fake.providerRefunds().length;
      expect(await execution.execute(second.refundId)).toBe('HELD');
      expect(w.fake.providerRefunds()).toHaveLength(before);
      expect(
        (await w.prisma.refund.findUniqueOrThrow({ where: { id: second.refundId } })).status,
      ).toBe('REQUESTED');
      // A person resolves the case: the held refund then executes exactly once.
      await w.prisma.paymentReconciliationCase.update({
        where: { id: conflict!.id },
        data: { status: 'RESOLVED', resolution: 'PROVIDER_CONFIRMED', resolvedAt: new Date() },
      });
      expect(await execution.execute(second.refundId)).toBe('EXECUTED');
      expect(await execution.execute(second.refundId)).toBe('SKIPPED');
      expect(w.fake.providerRefunds().filter((r) => r.refundId === second.refundId)).toHaveLength(
        1,
      );
    });

    it('balances the ledger: refunds_payable nets to zero after P4 and P5', async () => {
      const { refund } = await rejectedOrder();
      await execution.execute(refund.id);
      const entries = await w.prisma.ledgerEntry.findMany({
        where: { account: { code: 'refunds_payable' }, transaction: { sourceId: refund.id } },
      });
      expect(entries).toHaveLength(2);
      expect(
        entries.reduce(
          (n, e) => n + (e.direction === 'CREDIT' ? e.amountMinor : -e.amountMinor),
          0n,
        ),
      ).toBe(0n);
    });
  });

  describe('the database is the barrier', () => {
    it('refuses a refund over the captured amount, including two concurrent inserts', async () => {
      const { attemptId, orderId } = await paidOrder();
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      const payment = await paymentOf(orderId);
      const half = attempt.capturedMinor / 2n + 1n; // two halves exceed the capture
      const insert = (id: string, key: string) =>
        w.prisma.$executeRaw`
          INSERT INTO refunds (id, root_refund_id, payment_id, attempt_id, order_id, market_id, currency,
                               amount_minor, origin, reason_code, liability, status, provider_config_id, updated_at,
                               method, trigger_key, idempotency_key)
          VALUES (${id}::uuid, ${id}::uuid, ${payment.id}::uuid, ${attemptId}::uuid, ${orderId}::uuid,
                  ${payment.marketId}::uuid, ${attempt.currency}, ${half}, 'AUTOMATIC', 'ORDER_REJECTED',
                  'PREPAYMENT', 'REQUESTED', ${attempt.providerConfigId}::uuid, now(), 'PROVIDER', ${key},
                  ${'refund:' + id})`;
      const ids = [randomUUID(), randomUUID()];
      const results = await Promise.allSettled([
        insert(ids[0]!, `race:${ids[0]}`),
        insert(ids[1]!, `race:${ids[1]}`),
      ]);
      expect(results.map((r) => (r.status === 'rejected' ? String(r.reason) : 'ok'))).toContain(
        'ok',
      );
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const rejected = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(JSON.stringify(rejected.reason) + String(rejected.reason)).toContain(
        'payment_attempts_counters_check',
      );
      const after = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      expect(after.refundReservedMinor).toBe(half);
    });

    it('refuses to insert a refund for an attempt that was never captured, and a DELETE', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      const payment = await paymentOf(orderId);
      const id = randomUUID();
      await expect(
        w.prisma.$executeRaw`
          INSERT INTO refunds (id, root_refund_id, payment_id, attempt_id, order_id, market_id, currency,
                               amount_minor, origin, reason_code, liability, status, provider_config_id, updated_at,
                               method, trigger_key, idempotency_key)
          VALUES (${id}::uuid, ${id}::uuid, ${payment.id}::uuid, ${attempt.id}::uuid, ${orderId}::uuid,
                  ${payment.marketId}::uuid, ${attempt.currency}, 100, 'AUTOMATIC', 'ORDER_REJECTED',
                  'PREPAYMENT', 'REQUESTED', ${attempt.providerConfigId}::uuid, now(), 'PROVIDER', ${'x:' + id},
                  ${'refund:' + id})`,
      ).rejects.toThrow();
      const { refund } = await rejectedOrder();
      await expect(
        w.prisma.$executeRaw`DELETE FROM refunds WHERE id = ${refund.id}::uuid`,
      ).rejects.toThrow();
    });
  });

  describe('unapplied captures', () => {
    it('books P10/P11a and refunds a capture that arrives after the order was cancelled', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      await w.prisma.$transaction((tx) =>
        lifecycle.apply(tx, {
          orderId,
          to: 'CANCELLED',
          actor: { type: 'CUSTOMER', id: null },
          reasonCode: 'CUSTOMER_CANCELLED',
        }),
      );
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      await sync(attempt.id);
      const after = await attemptOf(orderId);
      expect(after).toMatchObject({ status: 'CAPTURED', captureRole: 'UNAPPLIED' });
      const [refund] = await refundsOf(orderId);
      expect(refund).toMatchObject({
        origin: 'AUTOMATIC',
        reasonCode: 'UNAPPLIED_CAPTURE',
        triggerKey: `unapplied:${attempt.id}`,
        amountMinor: after.capturedMinor,
      });
      expect(['online.unapplied_capture', 'online.unapplied_receipt']).toContain(
        (await kindsFor([attempt.id])).find((k) => k.startsWith('online.unapplied')),
      );
      expect(await execution.execute(refund!.id)).toBe('EXECUTED');
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund!.id } })).status).toBe(
        'SUCCEEDED',
      );
    });

    it('backfills an UNAPPLIED capture that S1 left without a refund, idempotently', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      await w.prisma.$transaction((tx) =>
        lifecycle.apply(tx, {
          orderId,
          to: 'CANCELLED',
          actor: { type: 'CUSTOMER', id: null },
          reasonCode: 'CUSTOMER_CANCELLED',
        }),
      );
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      await sync(attempt.id);
      // Simulate the S1 state: the refund and its postings never existed.
      await w.withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          'UPDATE payment_attempts SET refund_reserved_minor = 0, refunded_minor = 0 WHERE id = $1',
          [attempt.id],
        );
        await db.query('DELETE FROM refunds WHERE attempt_id = $1', [attempt.id]);
        await db.query('COMMIT');
      });
      const first = await backfill.unappliedCaptures(500);
      expect(first).toBeGreaterThanOrEqual(1);
      expect(await refundsOf(orderId)).toHaveLength(1);
      await backfill.unappliedCaptures(500);
      expect(await refundsOf(orderId)).toHaveLength(1);
    });
  });

  describe('migration-safe path for S1 cases', () => {
    it('turns an open REFUND_PENDING_S4 case into the order-closed refund and resolves it', async () => {
      const { orderId, attemptId, refund } = await rejectedOrder();
      const payment = await paymentOf(orderId);
      await w.withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          'UPDATE payment_attempts SET refund_reserved_minor = 0, refunded_minor = 0 WHERE id = $1',
          [attemptId],
        );
        await db.query('DELETE FROM refunds WHERE id = $1', [refund.id]);
        await db.query('COMMIT');
      });
      await w.prisma.paymentReconciliationCase.create({
        data: {
          kind: 'REFUND_PENDING_S4',
          subjectType: 'ATTEMPT',
          subjectId: attemptId,
          paymentId: payment.id,
          status: 'ESCALATED',
          evidence: [{ type: 'ORDER_CLOSED_AFTER_CAPTURE', reason: 'STORE_BUSY' }],
        },
      });
      expect(await backfill.closedOrders(500)).toBeGreaterThanOrEqual(1);
      const [created] = await refundsOf(orderId);
      expect(created).toMatchObject({ triggerKey: `order-closed:${orderId}`, status: 'REQUESTED' });
      expect(await casesOf(payment.id, 'REFUND_PENDING_S4')).toHaveLength(0);
      await backfill.closedOrders(500);
      expect(await refundsOf(orderId)).toHaveLength(1);
    });
  });

  describe('manual refunds with four eyes', () => {
    let support: Auth;
    let financeA: Auth;
    let financeB: Auth;
    beforeAll(async () => {
      support = await w.world.staff('SUPPORT');
      financeA = await w.world.staff('FINANCE');
      financeB = await w.world.staff('FINANCE');
    });
    const propose = (auth: Auth, orderId: string, amountMinor: string, over: object = {}) =>
      w
        .http()
        .post(`/api/v1/admin/orders/${orderId}/refund-requests`)
        .set(auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ amountMinor, reasonCode: 'GOODWILL', note: 'Customer complaint', ...over });
    const decide = (
      auth: Auth,
      id: string,
      action: 'approve' | 'reject' | 'cancel',
      body: object,
      key = `k-${randomUUID()}`,
    ) =>
      w
        .http()
        .post(`/api/v1/admin/refund-requests/${id}/${action}`)
        .set(auth)
        .set('Idempotency-Key', key)
        .send(body);

    it('refuses a proposal while the order is still open, and an over-limit amount', async () => {
      const open = await paidOrder();
      const early = await propose(support, open.orderId, '100');
      expect([early.status, early.body.error.code]).toEqual([409, 'USE_CANCELLATION']);
      const done = await completedOrder();
      const attempt = await attemptOf(done.orderId);
      const tooMuch = await propose(support, done.orderId, (attempt.capturedMinor + 1n).toString());
      expect([tooMuch.status, tooMuch.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    });

    it("never refunds one order through another order's payment or refund", async () => {
      const done = await completedOrder();
      const other = await completedOrder();
      const viaAttempt = await propose(support, done.orderId, '100', {
        attemptId: other.attemptId,
      });
      expect([viaAttempt.status, viaAttempt.body.error.code]).toEqual([409, 'REFUND_NOT_ALLOWED']);

      // A failed refund of the other order cannot be retried against this one.
      const p = await propose(support, other.orderId, '100').expect(201);
      await decide(financeA, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: allocationFor(100n),
      }).expect(200);
      const [failed] = await refundsOf(other.orderId);
      w.fake.setRefundScenario(failed!.id, 'fail');
      await execution.execute(failed!.id);
      const viaRefund = await propose(support, done.orderId, '100', {
        supersedesRefundId: failed!.id,
      });
      expect([viaRefund.status, viaRefund.body.error.code]).toEqual([
        409,
        'REFUND_NOT_SUPERSEDABLE',
      ]);
      expect(await w.prisma.refundRequest.count({ where: { orderId: done.orderId } })).toBe(0);
    });

    it("a proposer cannot cancel another proposer's refund; an approver can", async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      const colleague = await w.world.staff('SUPPORT');
      const body = { expectedVersion: p.body.data.version };
      const refused = await decide(colleague, p.body.data.id, 'cancel', body);
      expect([refused.status, refused.body.error.code]).toEqual([403, 'FORBIDDEN']);
      await decide(financeA, p.body.data.id, 'cancel', body).expect(200);
    });

    it('pages the proposals newest first; data stays an array, the cursor is in meta', async () => {
      const done = await completedOrder();
      const older = (await propose(support, done.orderId, '1').expect(201)).body.data.id;
      const newer = (await propose(support, done.orderId, '2').expect(201)).body.data.id;
      const get = (query: string) =>
        w.http().get(`/api/v1/admin/refund-requests?orderId=${done.orderId}&${query}`).set(support);
      const first = (await get('limit=1').expect(200)).body;
      expect(first.data.map((r: { id: string }) => r.id)).toEqual([newer]);
      const second = (await get(`limit=1&cursor=${first.meta.nextCursor}`).expect(200)).body;
      expect(second.data.map((r: { id: string }) => r.id)).toEqual([older]);
      expect(second.meta.nextCursor).toBeNull();
      expect((await get('').expect(200)).body.data).toHaveLength(2);
      const unknown = await get(`cursor=${randomUUID()}`);
      expect([unknown.status, unknown.body.error.code]).toEqual([400, 'INVALID_CURSOR']);
    });

    it('proposer cannot approve their own proposal, not even as FINANCE', async () => {
      const done = await completedOrder();
      const p = await propose(financeA, done.orderId, '100').expect(201);
      const own = await decide(financeA, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: allocationFor(100n),
      });
      expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
      expect(await refundsOf(done.orderId)).toHaveLength(0);
    });

    it('requires the approver to state who bears a post-completion refund (no default)', async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      const noAlloc = await decide(financeA, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
      });
      expect([noAlloc.status, noAlloc.body.error.code]).toEqual([400, 'ALLOCATION_REQUIRED']);
      const bad = await decide(financeA, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: { ...allocationFor(100n), platformAbsorbedMinor: '99' },
      });
      expect([bad.status, bad.body.error.code]).toEqual([400, 'ALLOCATION_UNBALANCED']);
      expect(await refundsOf(done.orderId)).toHaveLength(0);
    });

    it('approval creates the refund once (P9); the provider confirms it; support cannot approve', async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      const forbidden = await decide(support, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: allocationFor(100n),
      });
      expect(forbidden.status).toBe(403);
      const approved = await decide(financeB, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: allocationFor(100n),
      }).expect(200);
      expect(approved.body.data.status).toBe('APPROVED');
      const [refund] = await refundsOf(done.orderId);
      expect(refund).toMatchObject({
        origin: 'MANUAL',
        liability: 'COMPLETED',
        status: 'REQUESTED',
        amountMinor: 100n,
        refundRequestId: p.body.data.id,
      });
      expect(await execution.execute(refund!.id)).toBe('EXECUTED');
      expect(await kindsFor([refund!.id])).toEqual(['refund.disbursed', 'refund.liability']);
    });

    it('two concurrent approvals of one proposal create exactly one refund', async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      const call = (auth: Auth) =>
        decide(auth, p.body.data.id, 'approve', {
          expectedVersion: p.body.data.version,
          allocation: allocationFor(100n),
        });
      const [a, b] = await Promise.all([call(financeA), call(financeB)]);
      expect([a.status, b.status].sort()).toEqual([200, 409]);
      expect(await refundsOf(done.orderId)).toHaveLength(1);
    });

    it('a retry of a failed refund supersedes it: one liability, one disbursement, no second P4/P9', async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      await decide(financeA, p.body.data.id, 'approve', {
        expectedVersion: p.body.data.version,
        allocation: allocationFor(100n),
      }).expect(200);
      const [first] = await refundsOf(done.orderId);
      w.fake.setRefundScenario(first!.id, 'fail');
      await execution.execute(first!.id);
      // Resolve the failure case: a person looked at it and the money did not move.
      await w.prisma.paymentReconciliationCase.updateMany({
        where: { subjectType: 'REFUND', subjectId: first!.id },
        data: { status: 'RESOLVED', resolution: 'PROVIDER_CONFIRMED', resolvedAt: new Date() },
      });
      const retry = await propose(support, done.orderId, '100', {
        supersedesRefundId: first!.id,
      }).expect(201);
      await decide(financeB, retry.body.data.id, 'approve', {
        expectedVersion: retry.body.data.version,
      }).expect(200);
      const chain = await refundsOf(done.orderId);
      expect(chain).toHaveLength(2);
      expect(chain[1]).toMatchObject({ supersedesRefundId: first!.id, rootRefundId: first!.id });
      await execution.execute(chain[1]!.id);
      const kinds = await kindsFor([first!.id, chain[1]!.id]);
      expect(kinds.filter((k) => k === 'refund.liability')).toHaveLength(1);
      expect(kinds.filter((k) => k === 'refund.disbursed')).toHaveLength(1);
    });

    it('a rejected or cancelled proposal never creates a refund; a decided one cannot change', async () => {
      const done = await completedOrder();
      const p = await propose(support, done.orderId, '100').expect(201);
      const rejected = await decide(financeA, p.body.data.id, 'reject', {
        expectedVersion: p.body.data.version,
        note: 'Not justified',
      }).expect(200);
      expect(rejected.body.data.status).toBe('REJECTED');
      const again = await decide(financeB, p.body.data.id, 'approve', {
        expectedVersion: rejected.body.data.version,
        allocation: allocationFor(100n),
      });
      expect([again.status, again.body.error.code]).toEqual([409, 'REFUND_REQUEST_NOT_OPEN']);
      const p2 = await propose(support, done.orderId, '100').expect(201);
      await decide(support, p2.body.data.id, 'cancel', {
        expectedVersion: p2.body.data.version,
      }).expect(200);
      expect(await refundsOf(done.orderId)).toHaveLength(0);
    });

    it('requires a recent sign-in and an Idempotency-Key, and replays the same key', async () => {
      const done = await completedOrder();
      const noKey = await w
        .http()
        .post(`/api/v1/admin/orders/${done.orderId}/refund-requests`)
        .set(support)
        .send({ amountMinor: '100', reasonCode: 'GOODWILL', note: 'Customer complaint' });
      expect(noKey.status).toBe(400);
      const key = `k-${randomUUID()}`;
      const send = () =>
        w
          .http()
          .post(`/api/v1/admin/orders/${done.orderId}/refund-requests`)
          .set(support)
          .set('Idempotency-Key', key)
          .send({ amountMinor: '100', reasonCode: 'GOODWILL', note: 'Customer complaint' });
      const first = await send().expect(201);
      const second = await send().expect(201);
      expect(second.body.data.id).toBe(first.body.data.id);
      const me = await w.http().get('/api/v1/me').set(support).expect(200);
      await w.prisma.userSession.updateMany({
        where: { userId: me.body.data.id as string },
        data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
      });
      const stale = await propose(support, done.orderId, '200');
      expect([stale.status, stale.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
    });

    it('expires a proposal nobody decided', async () => {
      const done = await completedOrder();
      const p = await propose(financeA, done.orderId, '100').expect(201);
      await w.withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          "UPDATE refund_requests SET proposed_at = now() - interval '4 days' WHERE id = $1",
          [p.body.data.id],
        );
        await db.query('COMMIT');
      });
      expect(await requests.expireProposals(500)).toBeGreaterThanOrEqual(1);
      const row = await w.prisma.refundRequest.findUniqueOrThrow({
        where: { id: p.body.data.id as string },
      });
      expect([row.status, row.cancelReason]).toEqual(['CANCELLED', 'EXPIRED_PROPOSAL']);
    });
  });

  describe('the refunds of an order', () => {
    let support: Auth;
    let finance: Auth;
    beforeAll(async () => {
      support = await w.world.staff('SUPPORT');
      finance = await w.world.staff('FINANCE');
    });
    const get = (auth: Auth, orderId: string) =>
      w.http().get(`/api/v1/admin/orders/${orderId}/refunds`).set(auth);
    const read = async (orderId: string) =>
      (await get(support, orderId).expect(200)).body.data as {
        refundableMinor: string | null;
        refundableMethod: string | null;
        refunds: Record<string, unknown>[];
      };
    const propose = (orderId: string, amountMinor: bigint) =>
      w
        .http()
        .post(`/api/v1/admin/orders/${orderId}/refund-requests`)
        .set(support)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ amountMinor: amountMinor.toString(), reasonCode: 'GOODWILL', note: 'Complaint' });
    /** Proposed by support, approved by finance, borne by the platform. */
    async function approved(orderId: string, amountMinor: bigint) {
      const p = await propose(orderId, amountMinor).expect(201);
      await w
        .http()
        .post(`/api/v1/admin/refund-requests/${p.body.data.id}/approve`)
        .set(finance)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ expectedVersion: 0, allocation: allocationFor(amountMinor) })
        .expect(200);
      return p.body.data.id as string;
    }
    const capturedOf = async (orderId: string) => (await attemptOf(orderId)).capturedMinor;

    it('offers nothing for an open order, or for an order that does not exist', async () => {
      const open = await paidOrder();
      expect(await read(open.orderId)).toMatchObject({
        refundableMinor: null,
        refundableMethod: null,
        refunds: [],
      });
      const missing = await get(support, randomUUID());
      expect([missing.status, missing.body.error.code]).toEqual([404, 'ORDER_NOT_FOUND']);
    });

    it('shows the maximum the proposal accepts, lower after an approval, unchanged by a waiting one', async () => {
      const done = await completedOrder();
      const captured = await capturedOf(done.orderId);
      expect(await read(done.orderId)).toMatchObject({
        refundableMinor: captured.toString(),
        refundableMethod: 'PROVIDER',
      });
      await approved(done.orderId, 100n);
      const partly = await read(done.orderId);
      expect(partly.refundableMinor).toBe((captured - 100n).toString());
      // Exactly these fields: no provider reference or payload.
      expect(partly.refunds).toEqual([
        {
          id: expect.any(String),
          method: 'PROVIDER',
          status: 'REQUESTED',
          amountMinor: '100',
          currency: 'YER',
          origin: 'MANUAL',
          reasonCode: 'GOODWILL',
          createdAt: expect.any(String),
          settledAt: null,
          supersedesRefundId: null,
        },
      ]);
      const over = await propose(done.orderId, captured - 99n);
      expect([over.status, over.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
      await propose(done.orderId, captured - 100n).expect(201);
      expect((await read(done.orderId)).refundableMinor).toBe((captured - 100n).toString());
    });

    it('keeps the money of an unknown refund out of the maximum', async () => {
      const done = await completedOrder();
      const captured = await capturedOf(done.orderId);
      await approved(done.orderId, 100n);
      const [refund] = await refundsOf(done.orderId);
      w.fake.refundAmbiguous = true;
      await execution.execute(refund!.id);
      w.fake.refundAmbiguous = false;
      const view = await read(done.orderId);
      expect(view.refunds).toEqual([expect.objectContaining({ status: 'UNKNOWN' })]);
      expect(view.refundableMinor).toBe((captured - 100n).toString());
      const over = await propose(done.orderId, captured - 99n);
      expect([over.status, over.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    });

    it('offers nothing once everything is being refunded', async () => {
      const done = await completedOrder();
      await approved(done.orderId, await capturedOf(done.orderId));
      expect(await read(done.orderId)).toMatchObject({
        refundableMinor: null,
        refundableMethod: null,
      });
      const more = await propose(done.orderId, 1n);
      expect([more.status, more.body.error.code]).toEqual([409, 'REFUND_LIMIT_EXCEEDED']);
    });

    it('is for staff who may read payments', async () => {
      const done = await completedOrder();
      await get(finance, done.orderId).expect(200);
      await get(await w.world.staff('OPS_ADMIN'), done.orderId).expect(200);
      await get(done.customer.auth, done.orderId).expect(403);
    });
  });
});

/** Everything borne by the platform: balances for any refund (platformAbsorbed = the refund). */
function allocationFor(refundMinor: bigint) {
  return {
    merchantPayableReversalMinor: '0',
    commissionReversalMinor: '0',
    deliveryFeeReversalMinor: '0',
    platformDiscountReversalMinor: '0',
    platformAbsorbedMinor: refundMinor.toString(),
  };
}
