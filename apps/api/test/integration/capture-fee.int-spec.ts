import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import type { Auth } from '../helpers/marketplace.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { CaptureFeeFollowUpService } from '../../src/modules/payments/application/capture-fee-followup.service.js';
import type { ProviderObservation } from '../../src/modules/payments/application/online-payments.service.js';
import { ReconciliationService } from '../../src/modules/payments/application/reconciliation.service.js';
import { RefundBackfillService } from '../../src/modules/payments/application/refund-backfill.service.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import {
  FEE_FOLLOWUP_MAX_AGE_SECONDS,
  FEE_FOLLOWUP_MAX_READS,
} from '../../src/modules/payments/domain/capture-fee.js';
import { CaptureFeeFollowUpHandler } from '../../src/modules/payments/infrastructure/capture-fee-followup.js';
import { ReconciliationMetrics } from '../../src/modules/payments/infrastructure/reconciliation-metrics.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';

/**
 * T-PAYMENT-007: the provider's processing fee of a capture that was applied without it
 * (docs/payment-lifecycle.md §4.7), against real PostgreSQL with the fake sandbox provider set to
 * report fees. A webhook is the capture observation without a fee.
 */
describe('Capture fee follow-up (real API + PostgreSQL, fake sandbox provider)', () => {
  const scenario = (name: string, run: () => Promise<void>) => it(name, run, 90_000);
  const FEE = 3000n;
  let app: INestApplication;
  let w: OnlineWorld;
  let online: OnlinePaymentsService;
  let followUp: CaptureFeeFollowUpService;
  let reconciliation: ReconciliationService;
  let execution: RefundExecutionService;
  let backfill: RefundBackfillService;
  let lifecycle: OrderLifecycle;
  let finance: Auth;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    online = app.get(OnlinePaymentsService);
    followUp = app.get(CaptureFeeFollowUpService);
    reconciliation = app.get(ReconciliationService);
    execution = app.get(RefundExecutionService);
    backfill = app.get(RefundBackfillService);
    lifecycle = app.get(OrderLifecycle);
    finance = w.finance;
    w.fake.setDefaultScenario('session');
    w.fake.setReportsFee(true);
    await w.enableOnline();
  }, 120_000);

  afterEach(() => {
    w.fake.beforeCall = undefined;
    w.fake.setReportsFee(true);
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  // ── fixtures ───────────────────────────────────────────────────────────────

  const attemptRow = (id: string) => w.prisma.paymentAttempt.findUniqueOrThrow({ where: { id } });
  const refOf = (attemptId: string) => w.fake.sessionRefOf(attemptId);

  async function checkedOut() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
    });
    return { orderId, attemptId: attempt.id, paymentId: attempt.paymentId };
  }

  /** What the provider reports for the paid session right now. */
  async function reportOf(attemptId: string): Promise<ProviderObservation> {
    const outcome = await w.fake.status({
      providerPaymentId: '',
      providerSessionRef: refOf(attemptId),
    });
    return online.observationFrom(outcome, 'SYNC')!;
  }
  const apply = (attemptId: string, obs: ProviderObservation) =>
    w.prisma.$transaction((tx) => online.applyProviderObservation(tx, attemptId, obs));
  /** A provider event: the same capture, never with a fee. */
  async function webhook(attemptId: string) {
    const { fee: _none, ...obs } = await reportOf(attemptId);
    return apply(attemptId, { ...obs, source: 'WEBHOOK' });
  }
  /** Paid at the provider and applied from a webhook: CAPTURED with no fee. */
  async function captured(options: Parameters<typeof w.fake.pay>[1] = {}) {
    const order = await checkedOut();
    w.fake.pay(refOf(order.attemptId), options);
    await webhook(order.attemptId);
    return order;
  }
  async function cancelled() {
    const order = await checkedOut();
    await w.prisma.$transaction((tx) =>
      lifecycle.apply(tx, {
        orderId: order.orderId,
        to: 'CANCELLED',
        actor: { type: 'CUSTOMER', id: null },
        reasonCode: 'CUSTOMER_CANCELLED',
      }),
    );
    return order;
  }

  /** The posting lines of one attempt, by kind: `side code amount`. */
  async function lines(attemptId: string): Promise<Record<string, string[]>> {
    const rows = await w.prisma.ledgerTransaction.findMany({
      where: { sourceId: attemptId },
      include: { entries: { include: { account: true } } },
    });
    return Object.fromEntries(
      rows.map((t) => [
        t.kind,
        t.entries.map((e) => `${e.direction} ${e.account.code} ${e.amountMinor}`).sort(),
      ]),
    );
  }
  const feeLines = (fee: bigint) => [
    `CREDIT payment_provider_clearing ${fee}`,
    `DEBIT expense_processing_fees ${fee}`,
  ];
  const feePostings = (attemptId: string) =>
    w.prisma.ledgerTransaction.count({
      where: { sourceId: attemptId, kind: 'online.provider_fee' },
    });
  async function trialBalance(): Promise<bigint> {
    const rows = await w.prisma.$queryRaw<{ net: bigint }[]>`
      SELECT COALESCE(SUM(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor
                                           ELSE -e.amount_minor END), 0)::bigint AS net
        FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
       WHERE a.market_id = ${w.geo.marketId}::uuid`;
    return rows[0]!.net;
  }
  const casesOf = (attemptId: string, kind?: string) =>
    w.prisma.paymentReconciliationCase.findMany({
      where: { subjectId: attemptId, ...(kind ? { kind } : {}) },
      orderBy: { createdAt: 'asc' },
    });
  const openCasesOf = async (attemptId: string) =>
    (await casesOf(attemptId)).filter((c) => c.status !== 'RESOLVED').map((c) => c.kind);
  const requested = (attemptId: string) =>
    w.prisma.outboxMessage.count({
      where: { aggregateId: attemptId, eventType: 'payment.fee_followup_requested' },
    });
  const reads = (attemptId: string) =>
    w.fake.calls.filter((c) => c.op === 'status' && c.key === refOf(attemptId)).length;
  const due = (id: string) =>
    w.prisma.paymentAttempt.update({ where: { id }, data: { feeNextCheckAt: new Date(0) } });
  /** Only this attempt is left to the sweep, so a pass is deterministic. */
  async function onlyDue(id: string) {
    await w.prisma.$executeRaw`
      UPDATE payment_attempts SET fee_next_check_at = now() + interval '1 year'
       WHERE status = 'CAPTURED' AND fee_followup_ended_at IS NULL AND id <> ${id}::uuid`;
    await w.prisma.$executeRaw`
      UPDATE payment_attempts SET fee_next_check_at = NULL WHERE id = ${id}::uuid`;
  }
  const nothingRecorded = async (attemptId: string) => {
    expect(await attemptRow(attemptId)).toMatchObject({ feeMinor: null, feeCurrency: null });
    expect(await feePostings(attemptId)).toBe(0);
  };

  // ── the fee arrives ────────────────────────────────────────────────────────

  scenario('a webhook capture, then a read with the fee: one P1 and one P2', async () => {
    const { attemptId, orderId } = await captured();
    await nothingRecorded(attemptId);
    expect(await requested(attemptId)).toBe(1);
    w.fake.reportFee(refOf(attemptId), FEE);

    const message = await w.prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: attemptId, eventType: 'payment.fee_followup_requested' },
    });
    const registry = new EventHandlerRegistry();
    new CaptureFeeFollowUpHandler(registry, followUp).onModuleInit();
    const job = {
      messageId: message.id,
      eventType: message.eventType,
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      aggregateVersion: null,
      occurredAt: message.createdAt.toISOString(),
      payload: message.payload as Record<string, unknown>,
      headers: {},
    };
    await dispatchIntegrationEvent(job, registry, new ProcessedMessages(w.prisma));

    const attempt = await attemptRow(attemptId);
    expect([attempt.status, attempt.feeMinor, attempt.feeCurrency]).toEqual([
      'CAPTURED',
      FEE,
      attempt.currency,
    ]);
    expect(await lines(attemptId)).toEqual({
      'online.captured': [
        `CREDIT customer_prepayments ${attempt.capturedMinor}`,
        `DEBIT payment_provider_clearing ${attempt.capturedMinor}`,
      ],
      'online.provider_fee': feeLines(FEE),
    });
    expect(await trialBalance()).toBe(0n);
    // Nothing else moved: one capture, one order placement, one payment.captured.
    expect(
      await w.prisma.paymentTransition.count({
        where: { subjectId: attemptId, toStatus: 'CAPTURED' },
      }),
    ).toBe(1);
    expect(
      await w.prisma.outboxMessage.count({
        where: { aggregateId: attempt.paymentId, eventType: 'payment.captured' },
      }),
    ).toBe(1);
    expect((await w.prisma.order.findUniqueOrThrow({ where: { id: orderId } })).status).toBe(
      'PLACED',
    );
    expect(await openCasesOf(attemptId)).toEqual([]);
    // Replays of either path add nothing.
    expect((await webhook(attemptId)).outcome).toBe('DUPLICATE');
    expect((await apply(attemptId, await reportOf(attemptId))).outcome).toBe('DUPLICATE');
    await due(attemptId);
    expect(await followUp.run(attemptId)).toBe(false);
    expect(await feePostings(attemptId)).toBe(1);
  });

  scenario('a fee known at capture posts P2 there and needs no follow-up', async () => {
    const { attemptId } = await checkedOut();
    w.fake.pay(refOf(attemptId), { feeMinor: FEE });
    await online.syncAttempt(attemptId, 'SYSTEM');
    expect((await lines(attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
    expect((await webhook(attemptId)).outcome).toBe('DUPLICATE');
    expect(await requested(attemptId)).toBe(0);
    const before = reads(attemptId);
    expect(await followUp.run(attemptId)).toBe(false);
    expect(reads(attemptId)).toBe(before);
    expect(await feePostings(attemptId)).toBe(1);
  });

  scenario('20 concurrent late reports post one P2', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), FEE);
    const report = await reportOf(attemptId);
    const results = await Promise.all(
      Array.from({ length: 20 }, () => apply(attemptId, { ...report })),
    );
    expect(new Set(results.map((r) => r.outcome))).toEqual(new Set(['DUPLICATE']));
    expect(await feePostings(attemptId)).toBe(1);
    expect(await openCasesOf(attemptId)).toEqual([]);
  });

  scenario('two workers read one attempt once per turn', async () => {
    const { attemptId } = await captured();
    await onlyDue(attemptId);
    const before = reads(attemptId);
    const first = await Promise.all([followUp.sweep(), followUp.sweep()]);
    expect(first[0]! + first[1]!).toBe(1);
    expect(reads(attemptId)).toBe(before + 1);
    expect((await attemptRow(attemptId)).feeCheckCount).toBe(1);
    w.fake.reportFee(refOf(attemptId), FEE);
    await due(attemptId);
    await Promise.all([followUp.run(attemptId), followUp.run(attemptId), followUp.sweep()]);
    expect(reads(attemptId)).toBe(before + 2);
    expect(await feePostings(attemptId)).toBe(1);
  });

  scenario('a fee of zero is recorded, posts nothing and ends the reads', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), 0n);
    expect(await followUp.run(attemptId)).toBe(true);
    expect((await attemptRow(attemptId)).feeMinor).toBe(0n);
    expect(await feePostings(attemptId)).toBe(0);
    await due(attemptId);
    expect(await followUp.run(attemptId)).toBe(false);
  });

  scenario('a captured attempt from before the follow-up is picked up by the sweep', async () => {
    w.fake.setReportsFee(false);
    const { attemptId } = await captured();
    expect(await requested(attemptId)).toBe(0);
    await onlyDue(attemptId);
    expect(await followUp.sweep()).toBe(0); // a provider that reports no fees is not read
    w.fake.setReportsFee(true);
    w.fake.reportFee(refOf(attemptId), FEE);
    expect(await followUp.sweep()).toBe(1);
    expect((await lines(attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
  });

  scenario('a disabled provider config is still read', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), FEE);
    const config = { providerKey_mode: { providerKey: 'fake-sandbox', mode: 'SANDBOX' } };
    await w.prisma.paymentProviderConfig.update({ where: config, data: { enabled: false } });
    try {
      expect(await followUp.run(attemptId)).toBe(true);
    } finally {
      await w.prisma.paymentProviderConfig.update({ where: config, data: { enabled: true } });
    }
    expect(await feePostings(attemptId)).toBe(1);
  });

  // ── what is never recorded ─────────────────────────────────────────────────

  scenario('a fee in another currency: one case, nothing recorded, no more reads', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), 100n, 'EUR');
    expect(await followUp.run(attemptId)).toBe(true);
    await apply(attemptId, await reportOf(attemptId));
    await nothingRecorded(attemptId);
    expect(await casesOf(attemptId, 'FEE_CURRENCY_MISMATCH')).toHaveLength(1);
    expect(await casesOf(attemptId, 'FEE_NOT_REPORTED')).toHaveLength(0);
    await due(attemptId);
    expect(await followUp.run(attemptId)).toBe(false);

    // The same at capture time.
    const at = await checkedOut();
    w.fake.pay(refOf(at.attemptId), { feeMinor: 100n, feeCurrency: 'EUR' });
    await online.syncAttempt(at.attemptId, 'SYSTEM');
    await nothingRecorded(at.attemptId);
    expect(await casesOf(at.attemptId, 'FEE_CURRENCY_MISMATCH')).toHaveLength(1);
    expect(await requested(at.attemptId)).toBe(0);
    await due(at.attemptId);
    expect(await followUp.run(at.attemptId)).toBe(false);
  });

  scenario('a different second fee never overwrites the first: one escalated case', async () => {
    const { attemptId } = await checkedOut();
    w.fake.pay(refOf(attemptId), { feeMinor: FEE });
    await online.syncAttempt(attemptId, 'SYSTEM');
    w.fake.reportFee(refOf(attemptId), 3100n);
    const report = await reportOf(attemptId);
    await apply(attemptId, report);
    await apply(attemptId, report);
    expect((await attemptRow(attemptId)).feeMinor).toBe(FEE);
    expect((await lines(attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
    const [found, ...rest] = await casesOf(attemptId, 'STATE_CONFLICT');
    expect(rest).toHaveLength(0);
    expect(found!.status).toBe('ESCALATED');
    expect(found!.evidence).toEqual([
      expect.objectContaining({
        type: 'FEE_DIFFERS',
        amountMinor: '3100',
        recordedAmountMinor: '3000',
      }),
    ]);
  });

  scenario('a different payment reference is still a second payment, not a fee', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), FEE);
    const report = await reportOf(attemptId);
    const result = await apply(attemptId, { ...report, providerPaymentRef: 'fake-pi:other' });
    expect(result.outcome).toBe('ANOMALY');
    await nothingRecorded(attemptId);
    expect(JSON.stringify(await casesOf(attemptId, 'STATE_CONFLICT'))).toContain('SECOND_PAYMENT');
    // Without any reference nothing ties the fee to our payment.
    const { providerPaymentRef: _ref, ...unnamed } = report;
    expect((await apply(attemptId, unnamed)).outcome).toBe('DUPLICATE');
    await nothingRecorded(attemptId);
  });

  scenario('a report that fails an identity check never writes a fee', async () => {
    const { attemptId } = await captured();
    await w.withOwner((db) =>
      db.query(`UPDATE payment_attempts SET provider_account_ref = 'acct_ours' WHERE id = $1`, [
        attemptId,
      ]),
    );
    w.fake.reportFee(refOf(attemptId), FEE);
    const good = { ...(await reportOf(attemptId)), account: 'acct_ours' };
    const metadata = good.metadata!;
    const wrong: Partial<ProviderObservation>[] = [
      { metadata: { ...metadata, attemptId: randomUUID() } },
      { metadata: { ...metadata, paymentId: randomUUID() } },
      { metadata: { ...metadata, orderId: randomUUID() } },
      { metadata: { ...metadata, marketId: randomUUID() } },
      { livemode: true },
      { account: 'acct_theirs' },
      { currency: 'EUR' },
      { amountMinor: good.amountMinor! + 1n },
    ];
    for (const change of wrong) {
      expect((await apply(attemptId, { ...good, ...change })).outcome).toBe('DUPLICATE');
      await nothingRecorded(attemptId);
    }
    const [found, ...rest] = await casesOf(attemptId, 'STATE_CONFLICT');
    expect(rest).toHaveLength(0);
    expect(found!.status).toBe('ESCALATED');
    expect(JSON.stringify(found!.evidence)).toContain('FEE_IDENTITY_MISMATCH');
    await apply(attemptId, good);
    expect(await feePostings(attemptId)).toBe(1);
  });

  // ── unapplied money ────────────────────────────────────────────────────────

  scenario('an unapplied capture booked by P10 gets P2, at capture or later', async () => {
    const late = await cancelled();
    w.fake.pay(refOf(late.attemptId));
    await webhook(late.attemptId);
    const amount = (await attemptRow(late.attemptId)).capturedMinor;
    const p10 = [`CREDIT refunds_payable ${amount}`, `DEBIT payment_provider_clearing ${amount}`];
    expect(await lines(late.attemptId)).toEqual({ 'online.unapplied_capture': p10 });
    expect(await requested(late.attemptId)).toBe(1);
    const refunds = () =>
      w.prisma.refund.findMany({ where: { orderId: late.orderId }, orderBy: { id: 'asc' } });
    const before = await refunds();
    w.fake.reportFee(refOf(late.attemptId), FEE);
    expect(await followUp.run(late.attemptId)).toBe(true);
    expect(await lines(late.attemptId)).toEqual({
      'online.unapplied_capture': p10,
      'online.provider_fee': feeLines(FEE),
    });
    expect(await refunds()).toEqual(before);

    const atCapture = await cancelled();
    w.fake.pay(refOf(atCapture.attemptId), { feeMinor: FEE });
    await online.syncAttempt(atCapture.attemptId, 'SYSTEM');
    expect((await lines(atCapture.attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
    expect(await requested(atCapture.attemptId)).toBe(0);
    await due(atCapture.attemptId);
    expect(await followUp.run(atCapture.attemptId)).toBe(false);
    expect(await trialBalance()).toBe(0n);
  });

  scenario(
    'a mismatched capture booked by P11a gets its fee once, late or at capture',
    async () => {
      // Another amount than the attempt's: P11a, never P10. The provider still charged (D-060).
      const order = await checkedOut();
      const { amountMinor } = await attemptRow(order.attemptId);
      w.fake.pay(refOf(order.attemptId), { amountMinor: amountMinor + 100n });
      await webhook(order.attemptId);
      expect(Object.keys(await lines(order.attemptId))).toEqual(['online.unapplied_receipt']);
      expect(await requested(order.attemptId)).toBe(1);
      w.fake.reportFee(refOf(order.attemptId), FEE);
      const report = await reportOf(order.attemptId);
      await Promise.all([
        followUp.run(order.attemptId),
        ...Array.from({ length: 5 }, () => apply(order.attemptId, { ...report })),
      ]);
      await due(order.attemptId);
      await followUp.run(order.attemptId);
      expect((await lines(order.attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
      expect(await feePostings(order.attemptId)).toBe(1);

      const atCapture = await checkedOut();
      w.fake.pay(refOf(atCapture.attemptId), { amountMinor: amountMinor + 100n, feeMinor: FEE });
      await online.syncAttempt(atCapture.attemptId, 'SYSTEM');
      await online.syncAttempt(atCapture.attemptId, 'SYSTEM');
      expect((await lines(atCapture.attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
      expect(await feePostings(atCapture.attemptId)).toBe(1);
      expect(await trialBalance()).toBe(0n);
    },
  );

  scenario('a capture that is not ours gets P11a and no fee', async () => {
    // Not our metadata: P11a, and the fee is not even recorded.
    const foreign = await checkedOut();
    w.fake.pay(refOf(foreign.attemptId), { feeMinor: FEE, attemptIdInMetadata: randomUUID() });
    await online.syncAttempt(foreign.attemptId, 'SYSTEM');
    expect(Object.keys(await lines(foreign.attemptId))).toEqual(['online.unapplied_receipt']);
    await nothingRecorded(foreign.attemptId);
  });

  scenario(
    'a foreign-currency unapplied capture stays unposted, also after the backfill',
    async () => {
      const order = await checkedOut();
      w.fake.pay(refOf(order.attemptId), { currency: 'EUR', feeMinor: FEE, feeCurrency: 'EUR' });
      await online.syncAttempt(order.attemptId, 'SYSTEM');
      await backfill.unappliedCaptures(1000);
      expect(await lines(order.attemptId)).toEqual({});
      expect(await w.prisma.refund.count({ where: { attemptId: order.attemptId } })).toBe(0);
      await nothingRecorded(order.attemptId);
      expect(await followUp.run(order.attemptId)).toBe(false);
    },
  );

  scenario(
    'a fee recorded on an unapplied capture without P2 is posted without a read',
    async () => {
      const order = await cancelled();
      w.fake.pay(refOf(order.attemptId));
      await webhook(order.attemptId);
      // As the code before this change left it: the fee on the attempt, no P2.
      await w.prisma.paymentAttempt.update({
        where: { id: order.attemptId },
        data: { feeMinor: FEE, feeCurrency: (await attemptRow(order.attemptId)).currency },
      });
      const before = reads(order.attemptId);
      await onlyDue(order.attemptId);
      expect(await followUp.sweep()).toBe(1);
      expect(reads(order.attemptId)).toBe(before);
      expect((await lines(order.attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
      expect(await followUp.sweep()).toBe(0);
    },
  );

  // ── the fee arrives after the money moved on ───────────────────────────────

  scenario('a fee after the order completed still posts P2; P3 is unchanged', async () => {
    const { attemptId, orderId, paymentId } = await captured();
    const actor = { type: 'MERCHANT' as const, id: null };
    for (const to of ['ACCEPTED', 'PREPARING', 'READY'] as const) {
      await w.prisma.$transaction((tx) => lifecycle.apply(tx, { orderId, to, actor }));
    }
    await w.prisma.$transaction((tx) =>
      app.get(OrderFulfilmentAdapter).complete(tx, orderId, null, 'PLATFORM'),
    );
    const p3 = await lines(paymentId);
    w.fake.reportFee(refOf(attemptId), FEE);
    expect(await followUp.run(attemptId)).toBe(true);
    expect((await lines(attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
    expect(await lines(paymentId)).toEqual(p3);
    expect(await trialBalance()).toBe(0n);
  });

  scenario('a fee after a full refund still posts P2; the refund is unchanged', async () => {
    const { attemptId, orderId } = await captured();
    await w.prisma.$transaction((tx) =>
      lifecycle.apply(tx, {
        orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
    const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId } });
    await execution.execute(refund.id);
    const settled = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(settled.status).toBe('SUCCEEDED');
    const attempt = await attemptRow(attemptId);
    expect(attempt.refundedMinor).toBe(attempt.capturedMinor);
    w.fake.reportFee(refOf(attemptId), FEE);
    expect(await followUp.run(attemptId)).toBe(true);
    expect(await feePostings(attemptId)).toBe(1);
    expect(await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).toEqual(settled);
    expect((await attemptRow(attemptId)).refundedMinor).toBe(attempt.refundedMinor);
    expect(await trialBalance()).toBe(0n);
  });

  // ── uncertainty and bounds ─────────────────────────────────────────────────

  scenario('a provider timeout changes nothing and is retried later', async () => {
    const { attemptId } = await captured();
    w.fake.reportFee(refOf(attemptId), FEE);
    const before = await attemptRow(attemptId);
    w.fake.beforeCall = async (op) => {
      if (op === 'status') throw new Error('SANDBOX_TIMEOUT');
    };
    for (let i = 1; i <= 3; i += 1) {
      await due(attemptId);
      expect(await followUp.run(attemptId)).toBe(true);
      const now = await attemptRow(attemptId);
      expect([now.status, now.version, now.feeMinor, now.feeCheckCount]).toEqual([
        'CAPTURED',
        before.version,
        null,
        i,
      ]);
      expect(now.feeNextCheckAt!.getTime()).toBeGreaterThan(Date.now());
      expect(now.feeFollowupEndedAt).toBeNull();
    }
    expect(await followUp.run(attemptId)).toBe(false); // not due yet
    expect(await casesOf(attemptId)).toEqual([]);
    w.fake.beforeCall = undefined;
    await due(attemptId);
    expect(await followUp.run(attemptId)).toBe(true);
    expect(await feePostings(attemptId)).toBe(1);
  });

  scenario('the read holds no database lock', async () => {
    const { attemptId } = await captured();
    w.fake.beforeCall = async (op) => {
      if (op !== 'status') return;
      await w.withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query('SELECT id FROM payment_attempts WHERE id = $1 FOR UPDATE NOWAIT', [
          attemptId,
        ]);
        await db.query('ROLLBACK');
      });
      w.fake.reportFee(refOf(attemptId), FEE);
    };
    expect(await followUp.run(attemptId)).toBe(true);
    expect(await feePostings(attemptId)).toBe(1);
  });

  scenario('after the bound: one case, and a person’s later recheck books the fee', async () => {
    const { attemptId } = await captured();
    // A worker-only provider: built directly, as payment-reconciliation.int-spec.ts does.
    const metrics = new ReconciliationMetrics(
      w.prisma,
      { OTEL_ENABLED: false } as never,
      { setContext: () => undefined } as never,
    );
    await w.prisma.paymentAttempt.update({
      where: { id: attemptId },
      data: { feeCheckCount: FEE_FOLLOWUP_MAX_READS - 1, feeFollowupStartedAt: new Date() },
    });
    expect(await followUp.run(attemptId)).toBe(true);
    const [found] = await casesOf(attemptId);
    expect(found).toMatchObject({ kind: 'FEE_NOT_REPORTED', status: 'OPEN' });
    expect(await metrics.feeNotReported()).toBeGreaterThanOrEqual(1);
    await due(attemptId);
    expect(await followUp.run(attemptId)).toBe(false);
    await onlyDue(attemptId);
    expect(await followUp.sweep()).toBe(0);
    // The reconciliation job does not keep reading it either.
    await w.prisma.$executeRaw`
      UPDATE payment_reconciliation_cases SET next_check_at = CASE WHEN id = ${found!.id}::uuid
             THEN now() - interval '1 hour' ELSE now() + interval '1 year' END`;
    const before = reads(attemptId);
    await reconciliation.runDue();
    expect(reads(attemptId)).toBe(before);

    w.fake.reportFee(refOf(attemptId), FEE);
    const res = await w
      .http()
      .post(`/api/v1/admin/payment-cases/${found!.id}/recheck`)
      .set(finance)
      .expect(200);
    expect(res.body.data).toMatchObject({ result: 'CONFIRMED', case: { status: 'RESOLVED' } });
    expect((await lines(attemptId))['online.provider_fee']).toEqual(feeLines(FEE));
    expect(await openCasesOf(attemptId)).toEqual([]);
  });

  scenario('the age bound ends the reads too, and a later report closes the case', async () => {
    const { attemptId } = await captured();
    await w.prisma.paymentAttempt.update({
      where: { id: attemptId },
      data: {
        feeCheckCount: 1,
        feeFollowupStartedAt: new Date(Date.now() - (FEE_FOLLOWUP_MAX_AGE_SECONDS + 60) * 1000),
      },
    });
    expect(await followUp.run(attemptId)).toBe(true);
    expect(await openCasesOf(attemptId)).toEqual(['FEE_NOT_REPORTED']);
    w.fake.reportFee(refOf(attemptId), FEE);
    await apply(attemptId, await reportOf(attemptId));
    const [closed] = await casesOf(attemptId, 'FEE_NOT_REPORTED');
    expect(closed).toMatchObject({ status: 'RESOLVED', resolution: 'PROVIDER_CONFIRMED' });
    expect(await feePostings(attemptId)).toBe(1);
  });
});
