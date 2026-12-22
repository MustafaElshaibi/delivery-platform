import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import type { Auth } from '../helpers/marketplace.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import {
  OnlinePaymentsService,
  PaymentDeadlineService,
} from '../../src/modules/payments/payments.public.js';
import { ReconciliationService } from '../../src/modules/payments/application/reconciliation.service.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { ReconciliationMetrics } from '../../src/modules/payments/infrastructure/reconciliation-metrics.js';

/**
 * T-PAYMENT-005 (S5): reconciliation against real PostgreSQL with the fake sandbox provider. An
 * unconfirmed outcome is never guessed; only provider evidence, or two people for "not found",
 * ends it.
 */
describe('Payment reconciliation (real API + PostgreSQL, fake sandbox provider)', () => {
  /** Each scenario places real orders and runs several provider checks. */
  const scenario = (name: string, run: () => Promise<void>) => it(name, run, 90_000);
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  let reconciliation: ReconciliationService;
  let execution: RefundExecutionService;
  let lifecycle: OrderLifecycle;
  let deadlines: PaymentDeadlineService;
  let finance: Auth;
  let second: Auth;
  let support: Auth;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    reconciliation = app.get(ReconciliationService);
    execution = app.get(RefundExecutionService);
    lifecycle = app.get(OrderLifecycle);
    deadlines = app.get(PaymentDeadlineService);
    finance = w.finance;
    second = await w.world.staff('FINANCE');
    support = await w.world.staff('SUPPORT');
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
  }, 120_000);

  afterEach(() => {
    w.fake.beforeCall = undefined;
    w.fake.lookupInconclusive = false;
    w.fake.setDefaultScenario('session');
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  // ── fixtures ───────────────────────────────────────────────────────────────

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
  const orderStatus = async (orderId: string) =>
    (await w.prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status;
  const caseOf = (subjectId: string, kind?: string) =>
    w.prisma.paymentReconciliationCase.findFirstOrThrow({
      where: { subjectId, ...(kind ? { kind } : {}) },
      orderBy: { createdAt: 'desc' },
    });
  const caseById = (id: string) =>
    w.prisma.paymentReconciliationCase.findUniqueOrThrow({ where: { id } });
  const callsOf = (op: string) => w.fake.calls.filter((c) => c.op === op).length;

  async function shift(sql: string, params: unknown[]) {
    await w.withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(sql, params);
      await db.query('COMMIT');
    });
  }
  const ageAttempt = (id: string, seconds: number) =>
    shift(
      `UPDATE payment_attempts SET created_at = created_at - make_interval(secs => $2::int) WHERE id = $1`,
      [id, seconds],
    );
  const ageCase = (id: string, seconds: number) =>
    shift(
      `UPDATE payment_reconciliation_cases SET first_seen_at = first_seen_at - make_interval(secs => $2::int) WHERE id = $1`,
      [id, seconds],
    );
  /** Only the named case stays due, so a pass of the job is deterministic. */
  const onlyDue = (id: string) =>
    shift(
      `UPDATE payment_reconciliation_cases SET next_check_at = CASE WHEN id = $1 THEN now() ELSE now() + interval '1 year' END`,
      [id],
    );
  /** Makes the recorded checks two hours apart, the newest just now. */
  async function spreadChecks(id: string) {
    const row = await caseById(id);
    const entries = row.evidence as { type: string; at: string }[];
    const checks = entries.filter((e) => e.type === 'CHECK').length;
    let n = 0;
    const evidence = entries.map((e) =>
      e.type === 'CHECK'
        ? { ...e, at: new Date(Date.now() - (checks - ++n) * 7_200_000).toISOString() }
        : e,
    );
    await w.prisma.paymentReconciliationCase.update({ where: { id }, data: { evidence } });
  }
  async function check(caseId: string) {
    const claim = await reconciliation.claimById(caseId);
    return reconciliation.check(claim!, 'JOB');
  }

  /** An order whose session create timed out; the session exists unless `created` is false. */
  async function unknownCreate(created = true) {
    const placed = await w.placeOnline();
    w.fake.setDefaultScenario(created ? 'session-lost-response' : 'session-create-timeout');
    const res = await w.checkout(placed.customer, placed.orderId);
    expect([res.status, res.body.error.code]).toEqual([409, 'PAYMENT_START_UNCERTAIN']);
    w.fake.setDefaultScenario('session');
    const attempt = await attemptOf(placed.orderId);
    const found = await caseOf(attempt.id, 'ATTEMPT_CREATE_UNKNOWN');
    return { ...placed, attemptId: attempt.id, caseId: found.id };
  }

  async function paidOrder() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await online.syncAttempt(attempt.id, 'SYSTEM');
    return { orderId, customer, attemptId: attempt.id };
  }
  /** A paid, then rejected order: its automatic refund is REQUESTED. */
  async function refundedOrder() {
    const paid = await paidOrder();
    await w.prisma.$transaction((tx) =>
      lifecycle.apply(tx, {
        orderId: paid.orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
    const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId: paid.orderId } });
    return { ...paid, refundId: refund.id };
  }
  const refundById = (id: string) => w.prisma.refund.findUniqueOrThrow({ where: { id } });
  const disbursements = (refundId: string) =>
    w.prisma.ledgerTransaction.count({ where: { sourceId: refundId, kind: 'refund.disbursed' } });

  const admin = (auth: Auth, id: string, action: string, body: object, key = `k-${randomUUID()}`) =>
    w
      .http()
      .post(`/api/v1/admin/payment-cases/${id}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key)
      .send(body);
  const propose = async (auth: Auth, id: string) =>
    admin(auth, id, 'propose-resolution', {
      resolution: 'PROVIDER_NOT_FOUND',
      expectedVersion: (await caseById(id)).version,
      note: 'Nothing at the provider after several days',
    });
  const approve = async (auth: Auth, id: string) =>
    admin(auth, id, 'approve-resolution', { expectedVersion: (await caseById(id)).version });

  /** An escalated, old enough case with three spaced not-found checks. */
  async function readyForNotFound(caseId: string) {
    await ageCase(caseId, 3 * 86_400);
    for (let i = 0; i < 3; i += 1) await check(caseId);
    await spreadChecks(caseId);
  }

  // ── recovery from provider evidence ────────────────────────────────────────

  describe('unconfirmed session creates', () => {
    scenario(
      'recovers a timeout that later succeeded, replaying only the same key inside the window',
      async () => {
        const { orderId, attemptId, caseId } = await unknownCreate();
        w.fake.pay(w.fake.sessionRefOf(attemptId));
        await ageCase(caseId, 120);
        await onlyDue(caseId);
        const initiates = callsOf('initiate');
        expect(await reconciliation.runDue()).toBe(1);

        const attempt = await attemptOf(orderId);
        expect([attempt.status, attempt.captureRole]).toEqual(['CAPTURED', 'PRIMARY']);
        expect(await orderStatus(orderId)).toBe('PLACED');
        expect(callsOf('initiate')).toBe(initiates + 1);
        expect(w.fake.calls.filter((c) => c.op === 'initiate').at(-1)!.key).toBe(
          `payment-attempt:${attemptId}`,
        );
        const row = await caseById(caseId);
        expect([row.status, row.resolution]).toEqual(['RESOLVED', 'PROVIDER_CONFIRMED']);
        expect(row.leaseToken).toBeNull();
      },
    );

    scenario('after the window it searches by our metadata and never creates', async () => {
      const { orderId, attemptId, caseId } = await unknownCreate();
      await ageAttempt(attemptId, 7200);
      w.fake.pay(w.fake.sessionRefOf(attemptId));
      const initiates = callsOf('initiate');
      const report = await check(caseId);

      expect([report.result, report.resolved]).toEqual(['CONFIRMED', true]);
      expect(callsOf('initiate')).toBe(initiates);
      expect((await attemptOf(orderId)).status).toBe('CAPTURED');
      expect(await orderStatus(orderId)).toBe('PLACED');
    });

    scenario('a session found open for a closed order is expired, not left payable', async () => {
      const { orderId, attemptId, caseId } = await unknownCreate();
      await w.ageWindow(orderId, 2000);
      await deadlines.runDeadline(orderId);
      expect(await orderStatus(orderId)).toBe('CANCELLED');
      const initiates = callsOf('initiate');
      await check(caseId);

      expect(callsOf('initiate')).toBe(initiates);
      expect((await attemptOf(orderId)).status).toBe('EXPIRED');
      expect(w.fake.calls.some((c) => c.op === 'expire' && c.key === `expire:${attemptId}`)).toBe(
        true,
      );
      expect((await caseById(caseId)).status).toBe('RESOLVED');
    });

    scenario(
      'a customer retry outside the window starts a new attempt only when the provider holds nothing',
      async () => {
        const { orderId, customer, attemptId } = await unknownCreate(false);
        await ageAttempt(attemptId, 7200);

        w.fake.lookupInconclusive = true;
        const unsure = await w.checkout(customer, orderId);
        expect([unsure.status, unsure.body.error.code]).toEqual([409, 'PAYMENT_NEEDS_REVIEW']);
        expect(await w.prisma.paymentAttempt.count({ where: { orderId } })).toBe(1);
        expect((await attemptOf(orderId)).status).toBe('UNKNOWN');

        w.fake.lookupInconclusive = false;
        await w.checkout(customer, orderId).expect(200);
        const attempts = await w.prisma.paymentAttempt.findMany({
          where: { orderId },
          orderBy: { sequence: 'asc' },
        });
        expect(attempts.map((a) => [a.status, a.lastFailureCode])).toEqual([
          ['FAILED', 'PROVIDER_HOLDS_NOTHING'],
          ['REQUIRES_ACTION', null],
        ]);
        expect((await caseOf(attemptId)).status).toBe('RESOLVED');
      },
    );

    scenario(
      'a customer retry outside the window adopts the session the provider already has',
      async () => {
        const { orderId, customer, attemptId } = await unknownCreate();
        await ageAttempt(attemptId, 7200);
        const initiates = callsOf('initiate');
        const res = await w.checkout(customer, orderId).expect(200);
        expect(res.body.data.attemptId).toBe(attemptId);
        expect(callsOf('initiate')).toBe(initiates);
        expect((await attemptOf(orderId)).providerSessionRef).toBe(w.fake.sessionRefOf(attemptId));
      },
    );
  });

  describe('unconfirmed refunds', () => {
    scenario(
      'a refund later found SUCCEEDED is applied once and is never created again',
      async () => {
        const { refundId } = await refundedOrder();
        w.fake.setRefundScenario(refundId, 'timeout-after-create');
        await execution.execute(refundId);
        expect((await refundById(refundId)).status).toBe('UNKNOWN');
        const creates = callsOf('refund');
        const found = await caseOf(refundId, 'REFUND_UNKNOWN');
        await ageCase(found.id, 120);

        const report = await check(found.id);
        expect([report.result, report.resolved]).toEqual(['CONFIRMED', true]);
        expect((await refundById(refundId)).status).toBe('SUCCEEDED');
        // A later read of the same evidence changes nothing.
        await execution.syncRefund(refundId);
        expect(await disbursements(refundId)).toBe(1);
        expect(callsOf('refund')).toBe(creates);
        expect(w.fake.providerRefunds().filter((r) => r.refundId === refundId)).toHaveLength(1);
      },
    );

    scenario(
      'opens a case for a refund waiting too long and keeps asking until the provider settles it',
      async () => {
        const { refundId } = await refundedOrder();
        w.fake.setRefundScenario(refundId, 'pending');
        await execution.execute(refundId);
        await reconciliation.openStuckCases();
        expect(
          await w.prisma.paymentReconciliationCase.count({ where: { subjectId: refundId } }),
        ).toBe(0);
        await shift(
          `UPDATE refunds SET processing_started_at = processing_started_at - interval '3 days' WHERE id = $1`,
          [refundId],
        );
        await reconciliation.openStuckCases();
        const found = await caseOf(refundId, 'REFUND_UNKNOWN');
        expect((await check(found.id)).result).toBe('PENDING');
        expect((await refundById(refundId)).status).toBe('PROCESSING');

        w.fake.settleRefund(`fake-re:${refundId}`, 'SUCCEEDED');
        expect((await check(found.id)).resolved).toBe(true);
        expect(await disbursements(refundId)).toBe(1);
      },
    );

    scenario(
      'opens a case for a payment processing too long and resolves it on the capture',
      async () => {
        const { orderId, customer } = await w.placeOnline();
        await w.checkout(customer, orderId).expect(200);
        const attempt = await attemptOf(orderId);
        w.fake.process(w.fake.sessionRefOf(attempt.id));
        await online.syncAttempt(attempt.id, 'SYSTEM');
        await shift(
          `UPDATE payment_transitions SET created_at = created_at - interval '2 hours' WHERE subject_id = $1`,
          [attempt.id],
        );
        await reconciliation.openStuckCases();
        const found = await caseOf(attempt.id, 'ATTEMPT_UNKNOWN');
        expect((await check(found.id)).result).toBe('PENDING');
        expect((await caseById(found.id)).status).toBe('OPEN');

        w.fake.pay(w.fake.sessionRefOf(attempt.id));
        expect((await check(found.id)).resolved).toBe(true);
        expect(await orderStatus(orderId)).toBe('PLACED');
      },
    );
  });

  // ── the job ────────────────────────────────────────────────────────────────

  describe('the job', () => {
    scenario('two workers give one case one check', async () => {
      const { caseId } = await unknownCreate();
      await ageCase(caseId, 120);
      await onlyDue(caseId);
      w.fake.beforeCall = () => new Promise((r) => setTimeout(r, 300));
      const initiates = callsOf('initiate');
      const passes = await Promise.all([reconciliation.runDue(), reconciliation.runDue()]);
      expect(passes.sort()).toEqual([0, 1]);
      expect(callsOf('initiate')).toBe(initiates + 1);
    });

    scenario('two claims of one case: exactly one wins', async () => {
      const { caseId } = await unknownCreate();
      const claims = await Promise.all([
        reconciliation.claimById(caseId),
        reconciliation.claimById(caseId),
      ]);
      expect(claims.filter(Boolean)).toHaveLength(1);
    });

    scenario('waits the first delay before the first check', async () => {
      const { caseId } = await unknownCreate();
      await onlyDue(caseId);
      expect(await reconciliation.runDue()).toBe(0);
      expect((await caseById(caseId)).nextCheckAt.getTime()).toBeGreaterThan(Date.now() + 30_000);
    });

    scenario(
      'backs off exponentially with jitter, up to the maximum, and escalates at the threshold',
      async () => {
        const { attemptId, caseId } = await unknownCreate(false);
        await ageAttempt(attemptId, 7200);
        w.fake.lookupInconclusive = true;
        const expected = [60, 120, 240, 480, 960, 1920, 3600, 3600];
        for (const [i, seconds] of expected.entries()) {
          const before = Date.now();
          const report = await check(caseId);
          const row = await caseById(caseId);
          const delay = (row.nextCheckAt.getTime() - before) / 1000;
          expect(row.checkCount).toBe(i + 1);
          expect(delay).toBeGreaterThan(seconds * 0.9 - 2);
          expect(delay).toBeLessThan(Math.min(seconds * 1.1, 3600) + 2);
          expect(report.status).toBe(i + 1 >= 8 ? 'ESCALATED' : 'OPEN');
        }
        expect((await caseById(caseId)).escalatedAt).not.toBeNull();
        const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({
          where: { id: attemptId },
        });
        expect(attempt.status).toBe('UNKNOWN');
        // The gauge is a worker provider; read the same query it observes.
        const escalated = await new ReconciliationMetrics(
          app.get(PrismaService),
          { OTEL_ENABLED: false } as never,
          { setContext: () => undefined } as never,
        ).escalated();
        expect(escalated.some((r) => r.kind === 'ATTEMPT_CREATE_UNKNOWN' && r.count > 0)).toBe(
          true,
        );
        const open = await new ReconciliationMetrics(
          app.get(PrismaService),
          { OTEL_ENABLED: false } as never,
          { setContext: () => undefined } as never,
        ).open();
        const unknown = open.find((r) => r.kind === 'ATTEMPT_CREATE_UNKNOWN')!;
        expect([unknown.count > 0, unknown.oldestAge > 0]).toEqual([true, true]);
      },
    );

    scenario('escalates by age too', async () => {
      const { attemptId, caseId } = await unknownCreate(false);
      await ageAttempt(attemptId, 7200);
      await ageCase(caseId, 7 * 3600);
      expect((await check(caseId)).status).toBe('ESCALATED');
    });
  });

  // ── "not found at the provider" ────────────────────────────────────────────

  describe('the not-found resolution', () => {
    scenario(
      'is refused until escalated, old enough and checked enough, and needs two people',
      async () => {
        const { attemptId, caseId } = await unknownCreate(false);
        await ageAttempt(attemptId, 7200);
        await check(caseId);

        const early = await propose(finance, caseId);
        expect([early.status, early.body.error.code]).toEqual([409, 'CASE_NOT_ESCALATED']);
        await ageCase(caseId, 7 * 3600);
        await check(caseId);
        const young = await propose(finance, caseId);
        expect([young.status, young.body.error.code]).toEqual([409, 'CASE_TOO_YOUNG']);
        await ageCase(caseId, 3 * 86_400);
        const thin = await propose(finance, caseId);
        expect([thin.status, thin.body.error.code]).toEqual([
          409,
          'CASE_NOT_ENOUGH_NOT_FOUND_CHECKS',
        ]);
        await check(caseId);
        await spreadChecks(caseId);

        const support403 = await propose(support, caseId);
        expect(support403.status).toBe(403);
        const version = (await caseById(caseId)).version;
        const key = `k-${randomUUID()}`;
        const body = {
          resolution: 'PROVIDER_NOT_FOUND',
          expectedVersion: version,
          note: 'Nothing at the provider',
        };
        const proposed = await admin(finance, caseId, 'propose-resolution', body, key).expect(200);
        expect(proposed.body.data.status).toBe('RESOLUTION_PROPOSED');
        const replay = await admin(finance, caseId, 'propose-resolution', body, key).expect(200);
        expect(replay.body.data.version).toBe(proposed.body.data.version);

        const same = await approve(finance, caseId);
        expect([same.status, same.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
        const selfReject = await admin(finance, caseId, 'reject-resolution', {
          expectedVersion: proposed.body.data.version,
          note: 'Changed my mind',
        });
        expect(selfReject.status).toBe(403);
        const rejected = await admin(second, caseId, 'reject-resolution', {
          expectedVersion: proposed.body.data.version,
          note: 'Wait a little longer',
        }).expect(200);
        expect([rejected.body.data.status, rejected.body.data.proposedBy]).toEqual([
          'ESCALATED',
          null,
        ]);
        expect(
          (await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } })).status,
        ).toBe('UNKNOWN');
      },
    );

    scenario('is refused when the fresh check cannot answer or finds the object', async () => {
      const { attemptId, caseId } = await unknownCreate(false);
      await ageAttempt(attemptId, 7200);
      await readyForNotFound(caseId);

      w.fake.lookupInconclusive = true;
      const unsure = await propose(finance, caseId);
      expect([unsure.status, unsure.body.error.code]).toEqual([409, 'PROVIDER_CHECK_INCONCLUSIVE']);
      w.fake.lookupInconclusive = false;

      // The inconclusive answer ended the run of not-found answers: three more are needed.
      const broken = await propose(finance, caseId);
      expect(broken.body.error.code).toBe('CASE_NOT_ENOUGH_NOT_FOUND_CHECKS');
      for (let i = 0; i < 3; i += 1) await check(caseId);
      await spreadChecks(caseId);
      expect((await propose(finance, caseId)).status).toBe(200);
      expect((await caseById(caseId)).status).toBe('RESOLUTION_PROPOSED');

      // The session turns up before the second person approves.
      const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id: attemptId } });
      const order = await w.prisma.order.findUniqueOrThrow({ where: { id: attempt.orderId } });
      await w.fake.initiate(online.createRequest(attempt, order.paymentDeadline!));
      const refused = await approve(second, caseId);
      expect([refused.status, refused.body.error.code]).toEqual([409, 'PROVIDER_OBJECT_FOUND']);
      const row = await caseById(caseId);
      expect([row.status, row.resolution]).toEqual(['RESOLVED', 'PROVIDER_CONFIRMED']);
      expect((await attemptOf(attempt.orderId)).status).toBe('REQUIRES_ACTION');
    });

    scenario(
      'fails the attempt after two approvals; a later capture is unapplied and refunded',
      async () => {
        const { orderId, attemptId, caseId } = await unknownCreate(false);
        await ageAttempt(attemptId, 7200);
        await readyForNotFound(caseId);
        expect((await propose(finance, caseId)).status).toBe(200);
        const approved = await approve(second, caseId);
        expect([approved.status, approved.body.data.status, approved.body.data.resolution]).toEqual(
          [200, 'RESOLVED', 'PROVIDER_NOT_FOUND'],
        );
        const failed = await attemptOf(orderId);
        expect([failed.status, failed.lastFailureCode]).toEqual(['FAILED', 'PROVIDER_NOT_FOUND']);
        const row = await caseById(caseId);
        expect(row.resolvedBy).not.toBe(row.proposedBy);
        const history = await w.prisma.paymentTransition.findFirstOrThrow({
          where: { subjectId: attemptId, toStatus: 'FAILED' },
        });
        expect([history.source, history.actorType, history.actorId]).toEqual([
          'ADMIN',
          'USER',
          row.resolvedBy,
        ]);
        expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');

        // The provider reports the payment after all: recorded UNAPPLIED, refunded, order untouched.
        await w.prisma.$transaction((tx) =>
          online.applyProviderObservation(tx, attemptId, {
            kind: 'CAPTURED',
            source: 'WEBHOOK',
            amountMinor: failed.amountMinor,
            currency: failed.currency,
            providerPaymentRef: `fake-pi:${attemptId}`,
            livemode: false,
            account: null,
            metadata: {
              attemptId,
              paymentId: failed.paymentId,
              orderId,
              marketId: failed.marketId,
            },
          }),
        );
        const late = await attemptOf(orderId);
        expect([late.status, late.captureRole]).toEqual(['CAPTURED', 'UNAPPLIED']);
        const refund = await w.prisma.refund.findFirstOrThrow({ where: { attemptId } });
        expect(refund.triggerKey).toBe(`unapplied:${attemptId}`);
        expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');
      },
    );

    scenario(
      'fails an unconfirmed refund after two approvals, releasing the reserve but not the liability',
      async () => {
        const { refundId, attemptId } = await refundedOrder();
        w.fake.setRefundScenario(refundId, 'timeout');
        await execution.execute(refundId);
        const found = await caseOf(refundId, 'REFUND_UNKNOWN');
        await readyForNotFound(found.id);
        expect((await propose(finance, found.id)).status).toBe(200);
        expect((await caseById(found.id)).status).toBe('RESOLUTION_PROPOSED');
        expect((await approve(second, found.id)).status).toBe(200);

        expect((await refundById(refundId)).status).toBe('FAILED');
        const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({
          where: { id: attemptId },
        });
        expect(attempt.refundReservedMinor).toBe(0n);
        expect((await caseOf(refundId, 'REFUND_FAILED')).status).toBe('ESCALATED');
        expect(
          await w.prisma.ledgerTransaction.count({
            where: { sourceId: refundId, kind: 'refund.liability' },
          }),
        ).toBe(1);
        expect(await disbursements(refundId)).toBe(0);
      },
    );

    scenario(
      'cannot be proposed for something the provider has named, or for any other outcome',
      async () => {
        const { refundId } = await refundedOrder();
        w.fake.setRefundScenario(refundId, 'pending');
        await execution.execute(refundId);
        await shift(
          `UPDATE refunds SET processing_started_at = processing_started_at - interval '3 days' WHERE id = $1`,
          [refundId],
        );
        await reconciliation.openStuckCases();
        const found = await caseOf(refundId, 'REFUND_UNKNOWN');
        await ageCase(found.id, 3 * 86_400);
        await check(found.id);
        const named = await propose(finance, found.id);
        expect([named.status, named.body.error.code]).toEqual([409, 'NOT_FOUND_NOT_APPLICABLE']);
        for (const resolution of ['PROVIDER_CONFIRMED', 'SUCCEEDED', 'CAPTURED']) {
          await admin(finance, found.id, 'propose-resolution', {
            resolution,
            expectedVersion: 0,
            note: 'Mark it paid',
          }).expect(400);
        }
      },
    );
  });

  // ── the admin queue ────────────────────────────────────────────────────────

  describe('the admin queue', () => {
    scenario('pages every case once, newest first or the unresolved oldest first', async () => {
      const made = [];
      for (let i = 0; i < 3; i += 1) made.push(await unknownCreate(false));
      // Two cases first seen in the same millisecond still have one order (by id).
      await w.prisma.$executeRaw`
        UPDATE payment_reconciliation_cases SET first_seen_at =
          (SELECT first_seen_at FROM payment_reconciliation_cases WHERE id = ${made[0]!.caseId}::uuid)
        WHERE id = ${made[1]!.caseId}::uuid`;
      const get = (query: string) =>
        w.http().get(`/api/v1/admin/payment-cases?${query}`).set(support);
      const walk = async (query: string) => {
        const seen: string[] = [];
        let cursor: string | null = null;
        do {
          const page: { body: { data: { id: string }[]; meta: { nextCursor: string | null } } } =
            await get(`${query}&limit=1${cursor ? `&cursor=${cursor}` : ''}`).expect(200);
          seen.push(...page.body.data.map((c) => c.id));
          cursor = page.body.meta.nextCursor;
        } while (cursor);
        return seen;
      };
      const all = (await get('kind=ATTEMPT_CREATE_UNKNOWN').expect(200)).body;
      const ids = (all.data as { id: string }[]).map((c) => c.id);
      expect(all.meta.nextCursor).toBeNull();
      expect(await walk('kind=ATTEMPT_CREATE_UNKNOWN')).toEqual(ids);

      const resolved = await w.prisma.paymentReconciliationCase.findMany({
        where: { status: 'RESOLVED' },
        select: { id: true },
      });
      const done = new Set(resolved.map((c) => c.id));
      expect(await walk('kind=ATTEMPT_CREATE_UNKNOWN&sort=queue')).toEqual(
        ids.filter((id) => !done.has(id)).reverse(),
      );

      const ofOrder = await get(`orderId=${made[2]!.orderId}`).expect(200);
      expect(ofOrder.body.data.map((c: { id: string }) => c.id)).toEqual([made[2]!.caseId]);
      const unknown = await get(`cursor=${randomUUID()}`);
      expect([unknown.status, unknown.body.error.code]).toEqual([400, 'INVALID_CURSOR']);
      await get('limit=201').expect(400);
    });

    scenario(
      'lists, filters and shows sanitized evidence; a recheck applies only what the provider says',
      async () => {
        const { orderId, attemptId, caseId } = await unknownCreate();
        const list = await w
          .http()
          .get(
            `/api/v1/admin/payment-cases?status=OPEN&kind=ATTEMPT_CREATE_UNKNOWN&marketId=${w.geo.marketId}`,
          )
          .set(support)
          .expect(200);
        expect(list.body.data.map((c: { id: string }) => c.id)).toContain(caseId);
        const other = await w
          .http()
          .get(`/api/v1/admin/payment-cases?marketId=${randomUUID()}`)
          .set(support)
          .expect(200);
        expect(other.body.data).toEqual([]);

        await admin(support, caseId, 'recheck', {}).expect(403);
        const rechecked = await admin(finance, caseId, 'recheck', {}).expect(200);
        expect(rechecked.body.data.result).toBe('CONFIRMED');
        expect(rechecked.body.data.case.status).toBe('RESOLVED');
        const done = await admin(finance, caseId, 'recheck', {});
        expect([done.status, done.body.error.code]).toEqual([409, 'CASE_RESOLVED']);
        expect((await attemptOf(orderId)).status).toBe('REQUIRES_ACTION');
        expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');

        const detail = await w
          .http()
          .get(`/api/v1/admin/payment-cases/${caseId}`)
          .set(support)
          .expect(200);
        expect(detail.body.data.attempt.id).toBe(attemptId);
        expect(detail.body.data.orderId).toBe(orderId);
        const text = JSON.stringify(detail.body.data);
        expect(text).not.toMatch(/fake-pay|https?:|actionUrl/);
        expect(detail.body.data.evidence.length).toBeGreaterThan(1);
      },
    );

    scenario(
      'limits how often a person rechecks one case, and refuses unchecked kinds',
      async () => {
        const { attemptId, caseId } = await unknownCreate(false);
        await ageAttempt(attemptId, 7200);
        await admin(finance, caseId, 'recheck', {}).expect(200);
        const again = await admin(finance, caseId, 'recheck', {});
        expect([again.status, again.body.error.code]).toEqual([429, 'CASE_CHECKED_RECENTLY']);

        const attempt = await w.prisma.paymentAttempt.findUniqueOrThrow({
          where: { id: attemptId },
        });
        await w.prisma.$executeRaw`
        INSERT INTO payment_reconciliation_cases
          (id, kind, subject_type, subject_id, payment_id, status, evidence, updated_at)
        VALUES (uuidv7(), 'PROVIDER_DISPUTE', 'ATTEMPT', ${attemptId}::uuid,
                ${attempt.paymentId}::uuid, 'ESCALATED', '[]'::jsonb, now())`;
        const dispute = await caseOf(attemptId, 'PROVIDER_DISPUTE');
        const refused = await admin(finance, dispute.id, 'recheck', {});
        expect([refused.status, refused.body.error.code]).toEqual([409, 'CASE_NOT_CHECKABLE']);
      },
    );

    scenario('keeps only sanitized evidence in the database', async () => {
      const rows = await w.prisma.paymentReconciliationCase.findMany({
        where: { payment: { marketId: w.geo.marketId } },
      });
      expect(rows.length).toBeGreaterThan(5);
      const text = JSON.stringify(rows.map((r) => [r.evidence, r.resolutionEvidence]));
      expect(text).not.toMatch(/fake-pay|https?:|actionUrl/);
    });
  });
});
