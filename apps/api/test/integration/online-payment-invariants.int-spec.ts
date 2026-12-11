import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';

/**
 * T-PAYMENT-001 S1: every invariant of the payment aggregate that PostgreSQL itself enforces
 * (partial unique indexes, CHECKs, guard triggers, privileges). Each test names the constraint it
 * proves; they all run as the restricted runtime role, so they hold for the application too.
 */
describe('Online payment aggregate: database invariants', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  /** An order with a live REQUIRES_ACTION attempt. */
  let live: { orderId: string; paymentId: string; attemptId: string };
  /** An order whose payment is CAPTURED (primary attempt captured). */
  let paid: { orderId: string; paymentId: string; attemptId: string; amount: bigint };

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    w.fake.setDefaultScenario('session');
    await w.enableOnline();

    const a = await w.placeOnline();
    await w.checkout(a.customer, a.orderId).expect(200);
    const liveAttempt = await w.prisma.paymentAttempt.findFirstOrThrow({
      where: { orderId: a.orderId },
    });
    live = { orderId: a.orderId, paymentId: liveAttempt.paymentId, attemptId: liveAttempt.id };

    const b = await w.placeOnline();
    await w.checkout(b.customer, b.orderId).expect(200);
    const paidAttempt = await w.prisma.paymentAttempt.findFirstOrThrow({
      where: { orderId: b.orderId },
    });
    w.fake.pay(w.fake.sessionRefOf(paidAttempt.id));
    await online.syncAttempt(paidAttempt.id, 'SYSTEM');
    const payment = await w.prisma.payment.findFirstOrThrow({ where: { orderId: b.orderId } });
    paid = {
      orderId: b.orderId,
      paymentId: payment.id,
      attemptId: paidAttempt.id,
      amount: payment.expectedMinor,
    };
    expect(payment.status).toBe('CAPTURED');
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  const sql = (strings: TemplateStringsArray, ...values: unknown[]) =>
    w.prisma.$executeRaw(strings, ...values);

  /** A new attempt row exactly as the application writes one. */
  const newAttempt = async (paymentId: string, orderId: string, sequence: number) => {
    const p = await w.prisma.payment.findUniqueOrThrow({ where: { id: paymentId } });
    const config = await w.prisma.paymentProviderConfig.findFirstOrThrow({
      where: { providerKey: 'fake-sandbox', mode: 'SANDBOX' },
    });
    const id = randomUUID();
    return w.prisma.paymentAttempt.create({
      data: {
        id,
        paymentId,
        orderId,
        marketId: p.marketId,
        sequence,
        currency: p.currency,
        amountMinor: p.expectedMinor,
        providerConfigId: config.id,
        providerKey: 'fake-sandbox',
        providerMode: 'SANDBOX',
        idempotencyKey: `payment-attempt:${id}`,
        status: 'CREATED',
      },
    });
  };

  describe('duplicate-collection barriers', () => {
    it('payment_attempts_one_live: two concurrent attempts on one payment, exactly one is stored', async () => {
      const fresh = await w.placeOnline();
      const payment = await w.prisma.payment.findFirstOrThrow({
        where: { orderId: fresh.orderId },
      });
      const results = await Promise.allSettled([
        newAttempt(payment.id, fresh.orderId, 1),
        newAttempt(payment.id, fresh.orderId, 2),
      ]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      const failure = results.find((r) => r.status === 'rejected') as PromiseRejectedResult;
      expect(String(failure.reason)).toMatch(/payment_attempts_one_live|duplicate key|Unique/i);
      expect(await w.prisma.paymentAttempt.count({ where: { paymentId: payment.id } })).toBe(1);
    });

    it('payment_attempts_one_live: a second live attempt is refused while one is open', async () => {
      await expect(newAttempt(live.paymentId, live.orderId, 2)).rejects.toThrow(
        /payment_attempts_one_live|duplicate key|Unique/i,
      );
    });

    it('payment_attempts_one_primary: a second PRIMARY capture is refused by the index itself', async () => {
      // Triggers are bypassed (owner role, replica mode) to prove the INDEX alone stops it.
      await expect(
        w.withOwner(async (db) => {
          await db.query('BEGIN');
          try {
            await db.query("SET LOCAL session_replication_role = 'replica'");
            await db.query(
              `INSERT INTO payment_attempts (id, payment_id, order_id, market_id, sequence, currency,
                 amount_minor, provider_config_id, provider_key, provider_mode, idempotency_key,
                 status, capture_role, captured_minor, provider_payment_ref, updated_at)
               SELECT $2::uuid, payment_id, order_id, market_id, 2, currency, amount_minor,
                      provider_config_id, provider_key, provider_mode, 'payment-attempt:' || $2::text,
                      'CAPTURED', 'PRIMARY', amount_minor, 'second-primary', now()
                 FROM payment_attempts WHERE id = $1`,
              [paid.attemptId, randomUUID()],
            );
            await db.query('COMMIT');
          } catch (error) {
            await db.query('ROLLBACK');
            throw error;
          }
        }),
      ).rejects.toThrow(/payment_attempts_one_primary|duplicate key/i);
    });

    it('payments (order_id, method) is unique: an order has one online obligation', async () => {
      const p = await w.prisma.payment.findUniqueOrThrow({ where: { id: live.paymentId } });
      await expect(
        w.prisma.payment.create({
          data: {
            orderId: p.orderId,
            marketId: p.marketId,
            method: 'ONLINE',
            status: 'PENDING',
            currency: p.currency,
            expectedMinor: p.expectedMinor,
          },
        }),
      ).rejects.toThrow(/Unique|duplicate key|payments_/i);
    });
  });

  describe('money rules', () => {
    it('payments_online_guard: the obligation amount and snapshot are frozen', async () => {
      await expect(
        sql`UPDATE payments SET expected_minor = expected_minor + 1 WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/amount is frozen/);
      await expect(
        sql`UPDATE payments SET payment_deadline = payment_deadline + interval '1 hour' WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/snapshot is immutable/);
      await expect(
        sql`UPDATE payments SET max_attempts = 99 WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/snapshot is immutable/);
    });

    it('payments_captured_check: captured money can never exceed the obligation', async () => {
      await expect(
        sql`UPDATE payments SET captured_minor = expected_minor + 1 WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/payments_captured_check|primary attempt|captured/i);
    });

    it('payments_online_guard: captured money never decreases and CAPTURED is final', async () => {
      await expect(
        sql`UPDATE payments SET captured_minor = captured_minor - 1, version = version + 1 WHERE id = ${paid.paymentId}::uuid`,
      ).rejects.toThrow(/never decreases|payments_captured_check/);
      await expect(
        sql`UPDATE payments SET status = 'PENDING', version = version + 1 WHERE id = ${paid.paymentId}::uuid`,
      ).rejects.toThrow(/is not allowed/);
    });

    it('payments_online_guard: the primary attempt is set once, and only to a PRIMARY CAPTURED attempt', async () => {
      await expect(
        sql`UPDATE payments SET primary_attempt_id = ${live.attemptId}::uuid WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/PRIMARY CAPTURED|primary attempt/);
      await expect(
        sql`UPDATE payments SET primary_attempt_id = ${live.attemptId}::uuid, version = version + 1 WHERE id = ${paid.paymentId}::uuid`,
      ).rejects.toThrow(/set once|primary attempt/);
    });

    it('payments_online_guard: every status change moves the version by exactly one', async () => {
      await expect(
        sql`UPDATE payments SET status = 'EXPIRED' WHERE id = ${live.paymentId}::uuid`,
      ).rejects.toThrow(/version must increase by one|is not allowed/);
    });

    it('payment_attempts_primary_amount_check / guard: a captured attempt keeps its single amount', async () => {
      await expect(
        sql`UPDATE payment_attempts SET captured_minor = captured_minor + 1 WHERE id = ${paid.attemptId}::uuid`,
      ).rejects.toThrow(/single captured amount|payment_attempts_primary_amount_check|captured/i);
      await expect(
        sql`UPDATE payment_attempts SET captured_minor = captured_minor - 1 WHERE id = ${paid.attemptId}::uuid`,
      ).rejects.toThrow(/never decrease|single captured amount|captured/i);
    });

    it('payment_attempts_fee_check: provider fees cannot be negative', async () => {
      await expect(
        sql`UPDATE payment_attempts SET provider_fee_minor = -1 WHERE id = ${paid.attemptId}::uuid`,
      ).rejects.toThrow(/payment_attempts_fee_check|set once|fee/i);
    });
  });

  describe('attempt identity and lifecycle', () => {
    it('payment_attempts_guard: amount, provider, payment and key never change', async () => {
      await expect(
        sql`UPDATE payment_attempts SET amount_minor = amount_minor + 1 WHERE id = ${live.attemptId}::uuid`,
      ).rejects.toThrow(/immutable/);
      await expect(
        sql`UPDATE payment_attempts SET provider_key = 'other' WHERE id = ${live.attemptId}::uuid`,
      ).rejects.toThrow(/immutable/);
      await expect(
        sql`UPDATE payment_attempts SET idempotency_key = 'payment-attempt:changed' WHERE id = ${live.attemptId}::uuid`,
      ).rejects.toThrow(/immutable/);
    });

    it('payment_attempts_guard: illegal status edges are refused (no way back, none out of CAPTURED)', async () => {
      await expect(
        sql`UPDATE payment_attempts SET status = 'CREATED', version = version + 1 WHERE id = ${live.attemptId}::uuid`,
      ).rejects.toThrow(/is not allowed/);
      await expect(
        sql`UPDATE payment_attempts SET status = 'FAILED', version = version + 1 WHERE id = ${paid.attemptId}::uuid`,
      ).rejects.toThrow(/is not allowed/);
    });

    it('payment_attempts_guard: an attempt is never deleted, and starts CREATED with no money', async () => {
      await expect(
        sql`DELETE FROM payment_attempts WHERE id = ${live.attemptId}::uuid`,
      ).rejects.toThrow(/never deleted|permission denied/);
      const p = await w.prisma.payment.findUniqueOrThrow({ where: { id: paid.paymentId } });
      const config = await w.prisma.paymentProviderConfig.findFirstOrThrow({
        where: { providerKey: 'fake-sandbox' },
      });
      const id = randomUUID();
      await expect(
        w.prisma.paymentAttempt.create({
          data: {
            id,
            paymentId: p.id,
            orderId: paid.orderId,
            marketId: p.marketId,
            sequence: 2,
            currency: p.currency,
            amountMinor: p.expectedMinor,
            providerConfigId: config.id,
            providerKey: 'fake-sandbox',
            providerMode: 'SANDBOX',
            idempotencyKey: `payment-attempt:${id}`,
            status: 'CAPTURED',
            captureRole: 'PRIMARY',
            capturedMinor: p.expectedMinor,
          },
        }),
      ).rejects.toThrow(/starts CREATED|payment_attempts_/);
    });

    it('payment_attempts_guard: a new attempt must carry the obligation amount, currency and attempt limit', async () => {
      const fresh = await w.placeOnline();
      const p = await w.prisma.payment.findFirstOrThrow({ where: { orderId: fresh.orderId } });
      const config = await w.prisma.paymentProviderConfig.findFirstOrThrow({
        where: { providerKey: 'fake-sandbox' },
      });
      const base = {
        paymentId: p.id,
        orderId: fresh.orderId,
        marketId: p.marketId,
        currency: p.currency,
        providerConfigId: config.id,
        providerKey: 'fake-sandbox',
        providerMode: 'SANDBOX',
        status: 'CREATED' as const,
      };
      const make = (over: Record<string, unknown>) => {
        const id = randomUUID();
        return w.prisma.paymentAttempt.create({
          data: {
            id,
            sequence: 1,
            amountMinor: p.expectedMinor,
            idempotencyKey: `payment-attempt:${id}`,
            ...base,
            ...over,
          },
        });
      };
      await expect(make({ amountMinor: p.expectedMinor - 1n })).rejects.toThrow(
        /must equal the obligation/,
      );
      await expect(make({ sequence: 4 })).rejects.toThrow(/attempt limit reached/);
      await expect(make({ providerKey: 'other-provider' })).rejects.toThrow(
        /copied from its config/,
      );
      expect(await w.prisma.paymentAttempt.count({ where: { paymentId: p.id } })).toBe(0);
    });

    it('payment_attempts_action_url_check: a finished attempt holds no hosted-page URL', async () => {
      const row = await w.prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: paid.attemptId },
      });
      expect(row.actionUrl).toBeNull();
      await expect(
        sql`UPDATE payment_attempts SET action_url = 'https://pay.example/secret' WHERE id = ${paid.attemptId}::uuid`,
      ).rejects.toThrow(/payment_attempts_action_url_check|action_url/);
    });
  });

  describe('history and cases', () => {
    it('payment_transitions is append-only for the runtime role', async () => {
      const t = await w.prisma.paymentTransition.findFirstOrThrow({
        where: { paymentId: paid.paymentId },
      });
      await expect(
        sql`UPDATE payment_transitions SET reason_code = 'EDITED' WHERE id = ${t.id}::uuid`,
      ).rejects.toThrow(/immutable|permission denied/);
      await expect(sql`DELETE FROM payment_transitions WHERE id = ${t.id}::uuid`).rejects.toThrow(
        /immutable|permission denied/,
      );
      await expect(sql`TRUNCATE payment_transitions`).rejects.toThrow(
        /immutable|permission denied/,
      );
    });

    it('payment_reconciliation_cases_one_open: one open case per (kind, subject)', async () => {
      const make = () =>
        w.prisma.paymentReconciliationCase.create({
          data: {
            kind: 'ATTEMPT_UNKNOWN',
            subjectType: 'ATTEMPT',
            subjectId: live.attemptId,
            paymentId: live.paymentId,
            status: 'OPEN',
            evidence: [],
          },
        });
      await make();
      await expect(make()).rejects.toThrow(
        /payment_reconciliation_cases_one_open|Unique|duplicate/i,
      );
      const results = await Promise.allSettled([make(), make(), make()]);
      expect(results.every((r) => r.status === 'rejected')).toBe(true);
    });

    it('payment_reconciliation_cases: only known kinds, statuses and subjects are stored; none is deleted', async () => {
      await expect(
        w.prisma.paymentReconciliationCase.create({
          data: {
            kind: 'ATTEMPT_UNKNOWN',
            subjectType: 'NOT_A_SUBJECT',
            subjectId: randomUUID(),
            paymentId: live.paymentId,
            status: 'OPEN',
            evidence: [],
          },
        }),
      ).rejects.toThrow(/check|constraint/i);
      await expect(sql`DELETE FROM payment_reconciliation_cases`).rejects.toThrow(
        /permission denied/,
      );
      await expect(sql`TRUNCATE payment_reconciliation_cases`).rejects.toThrow(/permission denied/);
    });
  });
});
