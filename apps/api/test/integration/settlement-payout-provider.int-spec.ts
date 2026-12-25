import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { type AppEnv, ConfigValidationError, parseEnv } from '../../src/config/env.js';
import { ErrorCode } from '../../src/platform/http/error-codes.js';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PAYOUT_PROVIDER } from '../../src/modules/settlement/application/payout-provider.token.js';
import { PayoutProviderService } from '../../src/modules/settlement/application/payout-provider.service.js';
import { PayoutReconciliationService } from '../../src/modules/settlement/application/payout-reconciliation.service.js';
import { PayoutExecuteHandler } from '../../src/modules/settlement/infrastructure/payout-execute.handler.js';
import { SettlementMetrics } from '../../src/modules/settlement/infrastructure/settlement-metrics.js';
import { PayoutReturnService } from '../../src/modules/settlement/application/payout-return.service.js';
import { PayoutWebhookApplyService } from '../../src/modules/settlement/application/payout-webhook-apply.service.js';
import { PayoutWebhookInboxService } from '../../src/modules/settlement/application/payout-webhook-inbox.service.js';
import {
  type PreparePayoutInput,
  PayoutService,
} from '../../src/modules/settlement/application/payout.service.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import type { Stream } from '../../src/modules/settlement/domain/statement.js';
import { FakeSandboxPayoutAdapter } from '../../src/modules/settlement/infrastructure/fake-sandbox-payout.adapter.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-004 R7 (settlement-lifecycle §5.3, §6.6–6.7, §9 X8–X11/X15): provider payouts with
 * the in-process fake sandbox provider, against real PostgreSQL. No real provider exists.
 */

type Owner = 'PLATFORM' | 'MERCHANT';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const DEBIT_NORMAL = new Set(['platform_cash', 'merchant_receivable']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = () => ({ userId: randomUUID() });
const BANK = { name: 'Test Holder', bankName: 'Test Bank', accountNumber: 'ACCT99887766' };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;

describe('Settlement provider payouts (fake sandbox, real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let builder: StatementBuilderService;
  let approvals: StatementApprovalService;
  let invariant: SettlementInvariantService;
  let payouts: PayoutService;
  let provider: PayoutProviderService;
  let reconciliation: PayoutReconciliationService;
  let returns: PayoutReturnService;
  let destinations: PayoutDestinationService;
  let inbox: PayoutWebhookInboxService;
  let webhookApply: PayoutWebhookApplyService;
  let fake: FakeSandboxPayoutAdapter;
  let world: ReturnType<typeof marketplace>;
  let finance: Awaited<ReturnType<ReturnType<typeof marketplace>['staff']>>;
  const previousProvider = process.env['PAYOUT_PROVIDER'];

  beforeAll(async () => {
    process.env['PAYOUT_PROVIDER'] = 'fake-sandbox';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    builder = app.get(StatementBuilderService);
    approvals = app.get(StatementApprovalService);
    invariant = app.get(SettlementInvariantService);
    payouts = app.get(PayoutService);
    provider = app.get(PayoutProviderService);
    reconciliation = app.get(PayoutReconciliationService);
    returns = app.get(PayoutReturnService);
    destinations = app.get(PayoutDestinationService);
    inbox = app.get(PayoutWebhookInboxService);
    webhookApply = app.get(PayoutWebhookApplyService);
    fake = app.get<FakeSandboxPayoutAdapter>(PAYOUT_PROVIDER);
    world = marketplace(app);
    finance = await world.staff('FINANCE');
  });
  afterAll(async () => {
    await app.close();
    if (previousProvider === undefined) delete process.env['PAYOUT_PROVIDER'];
    else process.env['PAYOUT_PROVIDER'] = previousProvider;
  });

  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) => prisma.$transaction(work);

  async function market() {
    const m = await prisma.market.create({
      data: {
        code: `pp-${randomUUID().replaceAll('-', '')}`,
        name: 'Settlement provider payout integration',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
        status: 'INACTIVE',
      },
    });
    await ordering(world).setPolicy(finance, 'settlement.payouts', 'MARKET', m.id, {
      methods: ['BANK_TRANSFER', 'CASH', 'PROVIDER'],
      proposalExpiryHours: 72,
      feeBearer: 'PLATFORM',
    });
    return m;
  }

  async function post(marketId: string, debit: Account, credit: Account, amountMinor: bigint) {
    await inTx(async (tx) => {
      const ensure = ([code, ownerType, ownerId]: Account) =>
        ledger.ensureAccount(tx, {
          code,
          ownerType,
          ownerId,
          marketId,
          currency: 'YER',
          normalSide: DEBIT_NORMAL.has(code) ? 'DEBIT' : 'CREDIT',
        });
      const from = await ensure(debit);
      const to = await ensure(credit);
      await ledger.post(tx, {
        kind: 'test.settlement',
        sourceType: 'settlement_test',
        sourceId: randomUUID(),
        marketId,
        lines: [
          { accountId: from.id, direction: 'DEBIT', currency: 'YER', amountMinor },
          { accountId: to.id, direction: 'CREDIT', currency: 'YER', amountMinor },
        ],
      });
    });
  }

  const statement = (id: string) =>
    prisma.settlementStatement.findUniqueOrThrow({ where: { id }, omit: { periodStart: true } });
  const payout = (id: string) => prisma.settlementPayout.findUniqueOrThrow({ where: { id } });
  const casesOf = (payoutId: string) =>
    prisma.settlementPayoutCase.findMany({ where: { payoutId }, orderBy: { id: 'asc' } });
  const keyOf = (id: string) => `payout:${id}`;

  async function consistent(marketId: string, stream: Stream = 'MERCHANT') {
    const report = await invariant.check(marketId, stream);
    expect(report.mismatches).toEqual([]);
    expect(report.statementIds).toEqual([]);
  }

  async function approvedStatement(marketId: string, partyId: string) {
    await sleep(5);
    await builder.requestManualRun({
      marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const all = await prisma.settlementStatement.findMany({
      where: { partyId },
      orderBy: { id: 'asc' },
      omit: { periodStart: true },
    });
    const id = all.at(-1)!.id;
    for (const step of ['submit', 'approve'] as const) {
      const s = await statement(id);
      await approvals[step]({
        statementId: id,
        actorId: randomUUID(),
        expectedVersion: s.version,
        expectedHash: s.contentHash,
      });
    }
    return statement(id);
  }

  async function destination(marketId: string, partyId: string) {
    const id = await inTx((tx) =>
      destinations.propose(
        tx,
        { partyType: 'MERCHANT', partyId, marketId, method: 'PROVIDER', details: BANK },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, id, user()));
    return id;
  }

  async function owed(amountMinor: bigint) {
    const m = await market();
    const partyId = randomUUID();
    await post(m.id, CASH, payableOf(partyId), amountMinor);
    const s = await approvedStatement(m.id, partyId);
    const destinationId = await destination(m.id, partyId);
    return { m, partyId, s, destinationId };
  }
  type Owed = Awaited<ReturnType<typeof owed>>;

  const terms = (o: Owed, amountMinor: bigint): PreparePayoutInput => ({
    partyType: 'MERCHANT',
    partyId: o.partyId,
    marketId: o.m.id,
    method: 'PROVIDER',
    destinationId: o.destinationId,
    amountMinor,
  });
  const prepare = (input: PreparePayoutInput, actor = user()) =>
    inTx((tx) => payouts.prepare(tx, input, actor));
  const step = async (payoutId: string) => ({
    payoutId,
    expectedVersion: (await payout(payoutId)).version,
  });
  async function approve(payoutId: string, actor = user()) {
    const p = await payout(payoutId);
    return inTx((tx) =>
      payouts.approve(
        tx,
        { payoutId, expectedVersion: p.version, expectedHash: p.approvalHash },
        actor,
      ),
    );
  }
  async function requestExecution(payoutId: string, actor = user()) {
    const input = await step(payoutId);
    return inTx((tx) => provider.requestExecution(tx, input, actor));
  }

  /** Prepared, approved and sent to the worker (PROCESSING), the provider not yet called. */
  async function processing(o: Owed, amountMinor: bigint, executor = user()) {
    const id = await prepare(terms(o, amountMinor));
    await approve(id);
    expect(await requestExecution(id, executor)).toEqual({ materialChange: false });
    return { id, executor };
  }

  /** Runs the worker's job for the payout, as the outbox handler does. */
  const execute = (id: string) => provider.execute(id);

  /** One reconciliation read of the payout's open case, at the injected clock `now`. */
  async function readAt(payoutId: string, now: Date) {
    const c = await prisma.settlementPayoutCase.findFirstOrThrow({
      where: { payoutId, status: 'OPEN', kind: { in: ['UNKNOWN_OUTCOME', 'PROCESSING_STALE'] } },
    });
    const token = randomUUID();
    await prisma.settlementPayoutCase.update({
      where: { id: c.id },
      data: { leaseToken: token, leaseUntil: new Date(Date.now() + 60_000) },
    });
    return reconciliation.check({ id: c.id, payoutId, kind: c.kind, token }, now);
  }

  /** Runs `work` with part of the shared environment changed, then puts it back. */
  async function withEnv<T>(patch: Partial<AppEnv>, work: () => Promise<T>): Promise<T> {
    const env = (payouts as unknown as { env: Record<string, unknown> }).env;
    const saved = Object.fromEntries(Object.keys(patch).map((k) => [k, env[k]]));
    Object.assign(env, patch);
    try {
      return await work();
    } finally {
      Object.assign(env, saved);
    }
  }

  const issuesOf = (source: Record<string, string | undefined>): string[] => {
    try {
      parseEnv(source);
      return [];
    } catch (err) {
      if (err instanceof ConfigValidationError) return err.issues;
      throw err;
    }
  };

  const countOf = (sourceId: string, kind: string) =>
    prisma.ledgerTransaction.count({ where: { sourceId, kind } });

  async function receive(key: string, options: { eventId?: string; type?: string } = {}) {
    const signed = fake.signedEvent(key, options);
    const result = await inbox.receive({
      providerKey: 'fake-sandbox',
      rawBody: Buffer.from(signed.body),
      signatureOf: () => signed.signature,
    });
    return { ...signed, result };
  }
  async function applyWebhook(eventId: string) {
    const row = await prisma.payoutWebhookEvent.findFirstOrThrow({
      where: { providerKey: 'fake-sandbox', providerEventId: eventId },
    });
    return inTx((tx) => webhookApply.process(tx, row.id));
  }

  it('runs a provider payout to success: one call with the payout key, fee posted once (N14)', async () => {
    const o = await owed(100_000n);
    const { id, executor } = await processing(o, 100_000n);
    expect(await payout(id)).toMatchObject({
      status: 'PROCESSING',
      method: 'PROVIDER',
      providerKey: 'fake-sandbox',
      executedBy: executor.userId,
      providerCallAt: null,
    });
    const outbox = await prisma.outboxMessage.findMany({
      where: { aggregateId: id, eventType: 'payout.execute_requested' },
    });
    expect(outbox).toHaveLength(1);
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 100_000n });

    expect(await execute(id)).toBe('CALLED');
    expect(fake.initiateCount(keyOf(id))).toBe(1);
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING' });
    expect((await payout(id)).providerCallAt).not.toBeNull();
    expect((await payout(id)).providerRef).not.toBeNull();
    await consistent(o.m.id);

    fake.settle(keyOf(id), { feeMinor: 250n });
    const evt = await receive(keyOf(id));
    expect(evt.result).toBe('new');
    expect(await applyWebhook(evt.eventId)).toBe('APPLIED');
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED', confirmedBy: null });
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', paidMinor: 100_000n });
    expect(await countOf(id, 'payout.settled')).toBe(1);
    expect(await countOf(id, 'payout.fee')).toBe(1);
    expect((await payout(id)).feeLedgerTransactionId).not.toBeNull();
    await consistent(o.m.id);

    // The same event again, and a second event for the same fact: nothing changes.
    expect((await receive(keyOf(id), { eventId: evt.eventId })).result).toBe('duplicate');
    const again = await receive(keyOf(id));
    expect(await applyWebhook(again.eventId)).toBe('IGNORED');
    expect(await countOf(id, 'payout.settled')).toBe(1);
    expect(await countOf(id, 'payout.fee')).toBe(1);
    // A manual fee after the provider's is refused: once per payout.
    await expect(
      inTx(async (tx) =>
        payouts.recordFee(
          tx,
          { ...(await step(id)), feeMinor: 10n, reference: 'BANK-FEE-1' },
          user(),
        ),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_FEE_ALREADY_RECORDED' });
  });

  it('X8: a crash after the call mark, before the call, is redelivered and calls once with the same key', async () => {
    const o = await owed(5_000n);
    const { id } = await processing(o, 5_000n);
    provider.beforeProviderCall = async () => {
      throw new Error('crash before the call');
    };
    try {
      await expect(execute(id)).rejects.toThrow('crash before the call');
    } finally {
      provider.beforeProviderCall = undefined;
    }
    // The mark is committed, the provider heard nothing, the money is still reserved.
    expect((await payout(id)).providerCallAt).not.toBeNull();
    expect(fake.initiateCount(keyOf(id))).toBe(0);
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 5_000n });
    expect(await execute(id)).toBe('CALLED');
    expect(await execute(id)).toBe('SKIPPED');
    expect(await execute(id)).toBe('SKIPPED');
    expect(fake.initiateCount(keyOf(id))).toBe(1);
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING' });
  });

  it('X8: a crash between the provider call and its recording asks first, and does not call again', async () => {
    const o = await owed(6_000n);
    const { id } = await processing(o, 6_000n);
    provider.afterProviderCall = async () => {
      throw new Error('crash after the call');
    };
    try {
      await expect(execute(id)).rejects.toThrow('crash after the call');
    } finally {
      provider.afterProviderCall = undefined;
    }
    expect(fake.initiateCount(keyOf(id))).toBe(1);
    expect((await payout(id)).providerCallAt).not.toBeNull();
    expect((await payout(id)).providerRef).toBeNull();
    // The redelivery asks by the key: the provider holds it, so its answer is recorded (ADR-0043).
    expect(await execute(id)).toBe('FOUND');
    expect(fake.initiateCount(keyOf(id))).toBe(1);
    expect((await payout(id)).providerRef).not.toBeNull();
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING' });
    await consistent(o.m.id);
  });

  it('a decline before acceptance fails the payout and releases the reservation', async () => {
    const o = await owed(7_000n);
    const { id } = await processing(o, 7_000n);
    fake.inject('DECLINE');
    await execute(id);
    expect(await payout(id)).toMatchObject({ status: 'FAILED', providerRef: null });
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAYOUT_FAILED', reservedMinor: 0n });
    expect(await countOf(id, 'payout.settled')).toBe(0);
    await consistent(o.m.id);
  });

  it('X9: a timeout after acceptance is UNKNOWN, keeps the reservation, and a read settles it', async () => {
    const o = await owed(40_000n);
    const { id } = await processing(o, 40_000n);
    fake.inject('TIMEOUT_AFTER_ACCEPTANCE');
    await execute(id);
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN' });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 40_000n });
    await consistent(o.m.id);
    // A second payout cannot take the reserved money.
    await expect(prepare(terms(o, 40_000n))).rejects.toMatchObject({ code: expect.any(String) });
    // Manual outcome routes are not for provider payouts.
    await expect(
      inTx(async (tx) =>
        payouts.confirm(tx, { ...(await step(id)), evidenceReference: 'BANK-LINE-1' }, user()),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_PROVIDER_OUTCOME' });
    const open = await casesOf(id);
    expect(open.map((c) => [c.kind, c.status])).toEqual([['UNKNOWN_OUTCOME', 'OPEN']]);
    // The worker's gauge reads this query (T-OPS-002).
    const stats = await new SettlementMetrics(
      prisma,
      { OTEL_ENABLED: false } as never,
      { setContext: () => undefined } as never,
    ).openCases();
    expect(stats.find((r) => r.kind === 'UNKNOWN_OUTCOME')!.count).toBeGreaterThan(0);

    // The provider has not finished: still UNKNOWN→PROCESSING, reservation untouched.
    expect(await readAt(id, new Date(Date.now() + 10 * 60_000))).toBe('PENDING');
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING' });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 40_000n });

    fake.settle(keyOf(id));
    await readAt(id, new Date(Date.now() + 20 * 60_000));
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', reservedMinor: 0n });
    expect((await casesOf(id)).every((c) => c.status === 'RESOLVED')).toBe(true);
    await consistent(o.m.id);
  });

  it('a late success after UNKNOWN is applied once; a status outage is only recorded', async () => {
    const o = await owed(9_000n);
    const { id } = await processing(o, 9_000n);
    fake.inject('TIMEOUT_AFTER_ACCEPTANCE');
    await execute(id);
    fake.failNextStatus();
    expect(await readAt(id, new Date(Date.now() + 5 * 60_000))).toBe('ERROR');
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN' });
    fake.settle(keyOf(id));
    const evt = await receive(keyOf(id));
    expect(await applyWebhook(evt.eventId)).toBe('APPLIED');
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    const dup = await receive(keyOf(id));
    expect(await applyWebhook(dup.eventId)).toBe('IGNORED');
    expect(await countOf(id, 'payout.settled')).toBe(1);
    await consistent(o.m.id);
  });

  it('an amount mismatch opens a case and posts nothing', async () => {
    const o = await owed(20_000n);
    const { id } = await processing(o, 20_000n);
    fake.inject('AMOUNT_MISMATCH');
    await execute(id);
    // The provider's answer to the call already paid a different amount: one case, nothing posted.
    expect((await casesOf(id)).map((c) => c.kind)).toEqual(['AMOUNT_MISMATCH']);
    fake.settle(keyOf(id));
    const evt = await receive(keyOf(id));
    expect(await applyWebhook(evt.eventId)).toBe('IGNORED');
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING' });
    const cases = await casesOf(id);
    expect(cases).toEqual([
      expect.objectContaining({ kind: 'AMOUNT_MISMATCH', status: 'OPEN', observedCurrency: 'YER' }),
    ]);
    expect(cases[0]!.observedAmountMinor).not.toBe(20_000n);
    expect(await countOf(id, 'payout.settled')).toBe(0);
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 20_000n, paidMinor: 0n });
    await consistent(o.m.id);
  });

  it('refuses a webhook with a bad signature, an old timestamp or another provider', async () => {
    const o = await owed(3_000n);
    const { id } = await processing(o, 3_000n);
    await execute(id);
    const signed = fake.signedEvent(keyOf(id));
    const raw = Buffer.from(signed.body);
    const receiveWith = (signature: string, providerKey = 'fake-sandbox') =>
      inbox.receive({ providerKey, rawBody: raw, signatureOf: () => signature });
    await expect(receiveWith('t=1,v1=00')).rejects.toMatchObject({
      code: ErrorCode.VALIDATION_FAILED,
    });
    const old = fake.sign(Math.floor(Date.now() / 1000) - 86_400, signed.body);
    await expect(receiveWith(old)).rejects.toMatchObject({ code: ErrorCode.VALIDATION_FAILED });
    await expect(receiveWith(signed.signature, 'other-provider')).rejects.toMatchObject({
      code: ErrorCode.NOT_FOUND,
    });
    expect(
      await prisma.payoutWebhookEvent.count({ where: { providerEventId: signed.eventId } }),
    ).toBe(0);
  });

  it('X10: a bank return needs evidence and a second person; the reversal gives the money back', async () => {
    const o = await owed(60_000n);
    const { id } = await processing(o, 60_000n);
    await execute(id);
    fake.settle(keyOf(id));
    await applyWebhook((await receive(keyOf(id))).eventId);
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', paidMinor: 60_000n });

    // A bare RETURNED is refused by the database.
    await expect(
      prisma.$executeRaw`UPDATE settlement_payouts SET status = 'RETURNED', version = version + 1
        WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_payouts_return_check/);

    fake.bankReturn(keyOf(id));
    const evt = await receive(keyOf(id));
    expect(evt.body).toContain('payout.returned');
    expect(await applyWebhook(evt.eventId)).toBe('CASE_OPENED');
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    expect((await casesOf(id)).map((c) => [c.kind, c.status])).toEqual([
      ['RETURN_REPORTED', 'OPEN'],
    ]);

    const proposer = user();
    const propose = async (actor = proposer, evidenceReference = 'BANK-RETURN-1') =>
      inTx(async (tx) => returns.propose(tx, { ...(await step(id)), evidenceReference }, actor));
    await expect(propose(proposer, '   ')).rejects.toMatchObject({
      code: 'PAYOUT_EVIDENCE_REQUIRED',
    });
    await propose();
    await expect(
      inTx(async (tx) => returns.approve(tx, await step(id), proposer)),
    ).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    // The database refuses the same person twice, even with valid evidence and a real reversal id.
    await expect(
      prisma.$executeRaw`UPDATE settlement_payouts SET status = 'RETURNED', returned_at = now(),
          return_proposed_by = ${proposer.userId}::uuid, return_approved_by = ${proposer.userId}::uuid,
          return_evidence_reference = 'BANK-RETURN-1', return_ledger_transaction_id = ledger_transaction_id,
          version = version + 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_payouts_return_check/);

    const approver = user();
    await inTx(async (tx) => returns.approve(tx, await step(id), approver));
    const returned = await payout(id);
    expect(returned).toMatchObject({
      status: 'RETURNED',
      returnProposedBy: proposer.userId,
      returnApprovedBy: approver.userId,
      returnEvidenceReference: 'BANK-RETURN-1',
    });
    expect(returned.returnLedgerTransactionId).not.toBeNull();
    expect(returned.returnLedgerTransactionId).not.toBe(returned.ledgerTransactionId);
    // The statement keeps its history (counters are not touched); the invariant still holds.
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', paidMinor: 60_000n });
    await consistent(o.m.id);
    // The reversed amount is due again on the party's next statement.
    const next = await approvedStatement(o.m.id, o.partyId);
    expect(next.id).not.toBe(o.s.id);
    expect(next.periodNetMinor).toBe(60_000n);
    expect(next.payableMinor).toBe(60_000n);
    await consistent(o.m.id);
    // A repeat of the report after RETURNED changes nothing.
    const late = await receive(keyOf(id));
    expect(await applyWebhook(late.eventId)).toBe('IGNORED');
    expect(await payout(id)).toMatchObject({ status: 'RETURNED' });
  });

  it('X11: "not found" is never automatic; it needs age, spaced checks, a proposal and another approver', async () => {
    const o = await owed(12_000n);
    const executor = user();
    const { id } = await processing(o, 12_000n, executor);
    fake.inject('TIMEOUT_BEFORE_ACCEPTANCE');
    await execute(id);
    expect(fake.has(keyOf(id))).toBe(false);
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN' });

    // Too young: even a clean "not found" cannot be proposed.
    const base = Date.now() + 3 * DAY;
    const proposer = user();
    const propose = (now: Date, actor = proposer) =>
      inTx(async (tx) =>
        reconciliation.proposeNotFound(
          tx,
          { ...(await step(id)), reason: 'Provider has no record' },
          actor,
          now,
        ),
      );
    await expect(propose(new Date(Date.now() + HOUR))).rejects.toMatchObject({
      code: 'PAYOUT_TOO_YOUNG',
    });
    // Old enough but no spaced checks yet.
    await expect(propose(new Date(base))).rejects.toMatchObject({
      code: 'PAYOUT_NOT_ENOUGH_NOT_FOUND_CHECKS',
    });

    // Three "not found" answers, each more than an hour after the last.
    const first = await readAt(id, new Date(base));
    const second = await readAt(id, new Date(base + 30 * 60_000));
    expect([first, second]).toEqual(['NOT_FOUND', 'NOT_FOUND']);
    await expect(propose(new Date(base + 31 * 60_000))).rejects.toMatchObject({
      code: 'PAYOUT_NOT_ENOUGH_NOT_FOUND_CHECKS',
    });
    await readAt(id, new Date(base + 2 * HOUR));
    await readAt(id, new Date(base + 4 * HOUR));
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN' });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 12_000n });

    const at = new Date(base + 5 * HOUR);
    await propose(at);
    const approveAs = (actor: { userId: string }) =>
      inTx(async (tx) => reconciliation.approveNotFound(tx, await step(id), actor, at));
    await expect(approveAs(proposer)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(approveAs(executor)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await approveAs(user());
    expect(await payout(id)).toMatchObject({
      status: 'FAILED',
      failureCode: 'NOT_FOUND_AT_PROVIDER',
    });
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAYOUT_FAILED', reservedMinor: 0n });
    expect(await countOf(id, 'payout.settled')).toBe(0);
    await consistent(o.m.id);
  });

  it('X11: a "not found" run is broken by any other answer', async () => {
    const o = await owed(13_000n);
    const { id } = await processing(o, 13_000n);
    fake.inject('TIMEOUT_AFTER_ACCEPTANCE');
    await execute(id);
    const base = Date.now() + 3 * DAY;
    fake.hide(keyOf(id));
    await readAt(id, new Date(base));
    await readAt(id, new Date(base + 2 * HOUR));
    fake.hide(keyOf(id), false);
    // The provider has it after all: a pending answer, and the money is not released.
    expect(await readAt(id, new Date(base + 4 * HOUR))).toBe('PENDING');
    await expect(
      inTx(async (tx) =>
        reconciliation.proposeNotFound(
          tx,
          { ...(await step(id)), reason: 'x' },
          user(),
          new Date(base + 5 * HOUR),
        ),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_NOT_ENOUGH_NOT_FOUND_CHECKS' });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 13_000n });
  });

  it('X15: stuck payouts are swept into cases and never re-executed; escalation is a column', async () => {
    const o = await owed(8_000n);
    const { id } = await processing(o, 8_000n);
    await execute(id);
    const calls = fake.initiateCount(keyOf(id));
    // Processing for longer than the policy allows → a case; a second sweep opens nothing new.
    const later = new Date(Date.now() + 2 * DAY);
    await reconciliation.openStuckCases(later);
    expect(
      (await casesOf(id)).filter((c) => c.kind === 'PROCESSING_STALE' && c.status === 'OPEN'),
    ).toHaveLength(1);
    await reconciliation.openStuckCases(later);
    expect((await casesOf(id)).filter((c) => c.kind === 'PROCESSING_STALE')).toHaveLength(1);
    // The job's engine reads the provider (never initiates) and applies what it says.
    fake.settle(keyOf(id));
    await reconciliation.runDue(new Date(later.getTime() + HOUR), 500);
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(fake.initiateCount(keyOf(id))).toBe(calls);
    expect(await countOf(id, 'payout.settled')).toBe(1);
    await consistent(o.m.id);
  });

  it('X15: after a restore the execute message is replayed: a sent payout is not sent twice, an unsent one once', async () => {
    // The handler lives in the worker module: build it over the same service, as the worker does.
    const handler = new PayoutExecuteHandler({ register: () => undefined } as never, provider, {
      setContext: () => undefined,
      warn: () => undefined,
    } as never);
    const replay = async (payoutId: string) => {
      const row = await prisma.outboxMessage.findFirstOrThrow({
        where: { aggregateId: payoutId, eventType: 'payout.execute_requested' },
      });
      await handler.handle({
        messageId: row.id,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        aggregateVersion: null,
        payload: row.payload as Record<string, unknown>,
        headers: {},
        occurredAt: row.createdAt.toISOString(),
      });
    };
    const sentBefore = await owed(8_500n);
    const a = await processing(sentBefore, 8_500n);
    await execute(a.id);
    await replay(a.id);
    await replay(a.id);
    expect(fake.initiateCount(keyOf(a.id))).toBe(1);

    const unsent = await owed(8_600n);
    const b = await processing(unsent, 8_600n);
    await replay(b.id);
    await replay(b.id);
    expect(fake.initiateCount(keyOf(b.id))).toBe(1);
    expect(await payout(b.id)).toMatchObject({ status: 'PROCESSING' });
  });

  it('cancels at the call mark when the destination changed after the send, before any call', async () => {
    const o = await owed(4_000n);
    const { id } = await processing(o, 4_000n);
    await inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user()));
    expect(await execute(id)).toBe('CANCELLED');
    expect(fake.has(keyOf(id))).toBe(false);
    expect(await payout(id)).toMatchObject({ status: 'CANCELLED', failureCode: 'MATERIAL_CHANGE' });
    expect(await statement(o.s.id)).toMatchObject({ status: 'APPROVED', reservedMinor: 0n });
  });

  it('refuses the same change at the send step and a call after the mark is never cancelled', async () => {
    const o = await owed(2_000n);
    const id = await prepare(terms(o, 2_000n));
    await approve(id);
    await inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user()));
    expect(await requestExecution(id)).toEqual({ materialChange: true });
    expect(await payout(id)).toMatchObject({ status: 'CANCELLED' });

    const p = await owed(2_100n);
    const { id: sent } = await processing(p, 2_100n);
    await execute(sent);
    await expect(
      prisma.$executeRaw`UPDATE settlement_payouts SET status = 'CANCELLED', version = version + 1
        WHERE id = ${sent}::uuid`,
    ).rejects.toThrow();
    expect(await payout(sent)).toMatchObject({ status: 'PROCESSING' });
  });

  it('records a fee once, from the bank statement, and never for cash or before success', async () => {
    const o = await owed(30_000n);
    const { id } = await processing(o, 30_000n);
    await execute(id);
    await expect(
      inTx(async (tx) =>
        payouts.recordFee(
          tx,
          { ...(await step(id)), feeMinor: 100n, reference: 'BANK-FEE' },
          user(),
        ),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_STATE' });
    fake.settle(keyOf(id));
    await applyWebhook((await receive(keyOf(id))).eventId);
    expect(await countOf(id, 'payout.fee')).toBe(0);
    const actor = user();
    await inTx(async (tx) =>
      payouts.recordFee(
        tx,
        { ...(await step(id)), feeMinor: 300n, reference: 'BANK-FEE-9' },
        actor,
      ),
    );
    expect(await payout(id)).toMatchObject({
      feeReference: 'BANK-FEE-9',
      feeConfirmedBy: actor.userId,
    });
    expect(await countOf(id, 'payout.fee')).toBe(1);
    // N14 moves platform money only: no statement claims it.
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', paidMinor: 30_000n });
    await consistent(o.m.id);
  });

  it('refuses provider payouts in production, and the fake provider outside development', async () => {
    expect(() => new FakeSandboxPayoutAdapter({ NODE_ENV: 'production' })).toThrow(
      'FAKE_PAYOUT_PROVIDER_IN_PRODUCTION',
    );
    expect(() => new FakeSandboxPayoutAdapter({ NODE_ENV: 'staging' })).toThrow(
      'FAKE_PAYOUT_PROVIDER_NEEDS_SECRET',
    );
    expect(
      () =>
        new FakeSandboxPayoutAdapter({
          NODE_ENV: 'staging',
          PAYOUT_WEBHOOK_SECRET: 'a-private-staging-secret',
        }),
    ).not.toThrow();

    // The environment schema: only the fake-sandbox setting adds the issue, and at its own path.
    const base = { ...process.env, NODE_ENV: 'production' } as Record<string, string | undefined>;
    const disabled = issuesOf({ ...base, PAYOUT_PROVIDER: 'disabled' });
    const fakeInProduction = issuesOf({ ...base, PAYOUT_PROVIDER: 'fake-sandbox' });
    expect(disabled.filter((i) => i.startsWith('PAYOUT_PROVIDER:'))).toEqual([]);
    expect(fakeInProduction.filter((i) => i.startsWith('PAYOUT_PROVIDER:'))).toHaveLength(1);
    const staging = {
      ...process.env,
      NODE_ENV: 'staging',
      PAYOUT_PROVIDER: 'fake-sandbox',
    } as Record<string, string | undefined>;
    delete staging['PAYOUT_WEBHOOK_SECRET'];
    expect(issuesOf(staging).filter((i) => i.startsWith('PAYOUT_WEBHOOK_SECRET:'))).toHaveLength(1);

    // A party with plenty of headroom: the refusal is the provider rule, not a lack of money.
    const o = await owed(50_000n);
    const approved = await prepare(terms(o, 1_500n));
    await approve(approved);
    const production = {
      NODE_ENV: 'production',
      SETTLEMENT_PAYOUTS_PRODUCTION_ENABLED: true,
    } as const;
    await withEnv(production, async () => {
      await expect(prepare(terms(o, 1_500n))).rejects.toMatchObject({
        code: 'PAYOUT_PROVIDER_NOT_AVAILABLE',
      });
      await expect(requestExecution(approved)).rejects.toMatchObject({
        code: 'PAYOUT_PROVIDER_NOT_AVAILABLE',
      });
    });
    expect(await payout(approved)).toMatchObject({ status: 'APPROVED', executedBy: null });
    // Outside production the same terms are accepted: the refusal above was the environment.
    expect(await prepare(terms(o, 1_500n))).toBeDefined();
  });

  it('the manual routes refuse a provider payout, and the send step needs its own state', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 1_000n));
    await approve(id);
    await expect(
      inTx(async (tx) =>
        payouts.markSent(tx, { ...(await step(id)), externalReference: 'REF' }, user()),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_USE_EXECUTE' });
    await expect(
      inTx(async (tx) => payouts.reportUnknown(tx, await step(id), user())),
    ).rejects.toMatchObject({ code: 'PAYOUT_STATE' });
    await requestExecution(id);
    await expect(
      inTx(async (tx) => payouts.reportUnknown(tx, await step(id), user())),
    ).rejects.toMatchObject({ code: 'PAYOUT_PROVIDER_OUTCOME' });
    await expect(requestExecution(id)).rejects.toMatchObject({ code: 'PAYOUT_STATE' });
  });

  const applyAnswer = (id: string, outcome: Parameters<PayoutProviderService['applyOutcome']>[2]) =>
    inTx((tx) => provider.applyOutcome(tx, id, outcome, 'WEBHOOK'));

  it('a verified answer with another provider reference never releases the reservation', async () => {
    const o = await owed(11_000n);
    const { id } = await processing(o, 11_000n);
    await execute(id);
    expect(
      await applyAnswer(id, {
        kind: 'FAILED',
        providerRef: 'other-ref',
        code: 'INSUFFICIENT_FUNDS',
      }),
    ).toBe('CASE_OPENED');
    expect(await payout(id)).toMatchObject({ status: 'PROCESSING', failureCode: null });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 11_000n });
    expect((await casesOf(id)).map((c) => c.kind)).toEqual(['CONTRADICTORY_EVIDENCE']);

    const p = await owed(11_100n);
    const q = await processing(p, 11_100n);
    await execute(q.id);
    expect(await applyAnswer(q.id, { kind: 'UNKNOWN', providerRef: 'other-ref', code: 'X' })).toBe(
      'CASE_OPENED',
    );
    expect(await payout(q.id)).toMatchObject({ status: 'PROCESSING' });
    await consistent(o.m.id);
  });

  it('money in flight: a decline on a repeated call is UNKNOWN, an accepted answer after release opens a case', async () => {
    const o = await owed(14_000n);
    const { id } = await processing(o, 14_000n);
    provider.beforeProviderCall = async () => {
      throw new Error('crash before the call');
    };
    try {
      await expect(execute(id)).rejects.toThrow('crash before the call');
    } finally {
      provider.beforeProviderCall = undefined;
    }
    // The first call may have reached the provider before the crash: a decline proves nothing.
    fake.inject('DECLINE');
    await execute(id);
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN', failureCode: null });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 14_000n });

    // A payout declined on its first call is FAILED; a later "accepted" answer is not ignored.
    const p = await owed(14_100n);
    const q = await processing(p, 14_100n);
    fake.inject('DECLINE');
    await execute(q.id);
    expect(await payout(q.id)).toMatchObject({ status: 'FAILED' });
    expect(fake.has(keyOf(q.id))).toBe(false);
    expect(await applyAnswer(q.id, { kind: 'ACCEPTED', providerRef: 'late-ref' })).toBe(
      'CASE_OPENED',
    );
    expect((await casesOf(q.id)).map((c) => c.kind)).toEqual(['CONTRADICTORY_EVIDENCE']);
    expect(await payout(q.id)).toMatchObject({ status: 'FAILED' });
    // The provider remembers a decline: the same key gets the same answer again.
    const again = await fake.initiate({
      payoutId: q.id,
      idempotencyKey: keyOf(q.id),
      marketId: p.m.id,
      money: { amountMinor: 14_100n, currency: 'YER' },
      destination: { destinationId: p.destinationId, version: 1, details: {} },
    });
    expect(again).toMatchObject({ kind: 'DECLINED' });
  });

  it('two deliveries at once call the provider with one key and decide once', async () => {
    const o = await owed(15_000n);
    const { id } = await processing(o, 15_000n);
    fake.inject('DECLINE');
    const results = await Promise.all([execute(id), execute(id)]);
    expect(results).toContain('CALLED');
    expect(await payout(id)).toMatchObject({ status: 'FAILED' });
    expect(fake.initiateCount(keyOf(id))).toBeLessThanOrEqual(2);
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 0n });
    expect(await countOf(id, 'payout.settled')).toBe(0);
    expect((await casesOf(id)).filter((c) => c.kind === 'CONTRADICTORY_EVIDENCE')).toEqual([]);
    await consistent(o.m.id);

    const p = await owed(15_100n);
    const q = await processing(p, 15_100n);
    const results2 = await Promise.all([execute(q.id), execute(q.id)]);
    expect(results2).toContain('CALLED');
    expect(fake.initiateCount(keyOf(q.id))).toBeLessThanOrEqual(2);
    expect(await payout(q.id)).toMatchObject({ status: 'PROCESSING' });
  });

  it('a webhook and a status read for the same payout at once give one outcome and one posting', async () => {
    const o = await owed(16_000n);
    const { id } = await processing(o, 16_000n);
    await execute(id);
    fake.settle(keyOf(id), { feeMinor: 100n });
    const evt = await receive(keyOf(id));
    await reconciliation.openStuckCases(new Date(Date.now() + 2 * DAY));
    const [webhook, read] = await Promise.all([
      applyWebhook(evt.eventId),
      readAt(id, new Date(Date.now() + 2 * DAY + HOUR)),
    ]);
    expect([webhook, read]).toEqual(
      expect.arrayContaining([expect.stringMatching(/^(APPLIED|IGNORED|CONFIRMED)$/)]),
    );
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED' });
    expect(await countOf(id, 'payout.settled')).toBe(1);
    expect(await countOf(id, 'payout.fee')).toBe(1);
    expect(await statement(o.s.id)).toMatchObject({ status: 'PAID', paidMinor: 16_000n });
    await consistent(o.m.id);
  });

  it('after the call mark a changed destination is never re-sent: the payout becomes UNKNOWN', async () => {
    const o = await owed(17_000n);
    const { id } = await processing(o, 17_000n);
    provider.beforeProviderCall = async () => {
      throw new Error('crash before the call');
    };
    try {
      await expect(execute(id)).rejects.toThrow('crash before the call');
    } finally {
      provider.beforeProviderCall = undefined;
    }
    await inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user()));
    await execute(id);
    expect(fake.initiateCount(keyOf(id))).toBe(0);
    expect(await payout(id)).toMatchObject({ status: 'UNKNOWN' });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 17_000n });
  });

  it('a payout that was never called can be cancelled by another person, never one that was', async () => {
    const o = await owed(18_000n);
    const executor = user();
    const { id } = await processing(o, 18_000n, executor);
    const cancel = (actor: { userId: string }, reason = 'Execute message lost') =>
      inTx(async (tx) => provider.cancelUnsent(tx, { ...(await step(id)), reason }, actor));
    await expect(cancel(executor)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(cancel(user(), 'x')).rejects.toMatchObject({ code: 'REASON_REQUIRED' });
    await cancel(user());
    expect(await payout(id)).toMatchObject({
      status: 'CANCELLED',
      failureCode: 'UNSENT_CANCELLED',
    });
    expect(await statement(o.s.id)).toMatchObject({ reservedMinor: 0n });
    expect(await execute(id)).toBe('SKIPPED');
    expect(fake.initiateCount(keyOf(id))).toBe(0);

    const p = await owed(18_100n);
    const sent = await processing(p, 18_100n);
    await execute(sent.id);
    await expect(
      inTx(async (tx) =>
        provider.cancelUnsent(tx, { ...(await step(sent.id)), reason: 'Changed my mind' }, user()),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_CALL_STARTED' });
  });

  it('the fee needs another person than the sender, is at most the payout, and a bad provider fee opens a case', async () => {
    const o = await owed(19_000n);
    const executor = user();
    const { id } = await processing(o, 19_000n, executor);
    await execute(id);
    fake.settle(keyOf(id));
    await applyWebhook((await receive(keyOf(id))).eventId);
    const record = (actor: { userId: string }, feeMinor: bigint) =>
      inTx(async (tx) =>
        payouts.recordFee(tx, { ...(await step(id)), feeMinor, reference: 'BANK-FEE-1' }, actor),
      );
    await expect(record(executor, 100n)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(record(user(), 19_001n)).rejects.toMatchObject({ code: 'PAYOUT_FEE_INVALID' });
    await expect(
      prisma.$executeRaw`UPDATE settlement_payouts SET fee_minor = 10, fee_reference = 'BANK-FEE-1',
          fee_confirmed_by = executed_by, fee_ledger_transaction_id = ledger_transaction_id,
          version = version + 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_payouts_fee_check/);
    expect(await countOf(id, 'payout.fee')).toBe(0);

    const p = await owed(19_100n);
    const q = await processing(p, 19_100n);
    await execute(q.id);
    fake.settle(keyOf(q.id), { feeMinor: 19_101n });
    expect(await applyWebhook((await receive(keyOf(q.id))).eventId)).toBe('APPLIED');
    expect(await payout(q.id)).toMatchObject({ status: 'SUCCEEDED', feeMinor: 0n });
    expect(await countOf(q.id, 'payout.fee')).toBe(0);
    expect((await casesOf(q.id)).map((c) => c.kind)).toEqual(['CONTRADICTORY_EVIDENCE']);
  });

  it('a cash payout is never returned through a bank', async () => {
    const m = await market();
    const partyId = randomUUID();
    await post(m.id, CASH, payableOf(partyId), 10_000n);
    const s = await approvedStatement(m.id, partyId);
    const destinationId = await inTx(async (tx) => {
      const d = await destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId: m.id,
          method: 'CASH',
          details: { name: 'Cash Receiver' },
        },
        user(),
      );
      return d;
    });
    await inTx((tx) => destinations.verify(tx, destinationId, user()));
    const id = await prepare({
      partyType: 'MERCHANT',
      partyId,
      marketId: m.id,
      method: 'CASH',
      destinationId,
      amountMinor: 10_000n,
    });
    await approve(id);
    const sender = user();
    await inTx(async (tx) =>
      payouts.markSent(tx, { ...(await step(id)), externalReference: 'REF-CASH' }, sender),
    );
    await inTx(async (tx) =>
      payouts.confirm(tx, { ...(await step(id)), evidenceReference: 'SIGNED-RECEIPT-1' }, user()),
    );
    expect(await payout(id)).toMatchObject({ status: 'SUCCEEDED', method: 'CASH' });
    await expect(
      inTx(async (tx) =>
        returns.propose(tx, { ...(await step(id)), evidenceReference: 'BANK-RETURN-9' }, user()),
      ),
    ).rejects.toMatchObject({ code: 'PAYOUT_CASH_NOT_RETURNABLE' });
    await expect(
      prisma.$executeRaw`UPDATE settlement_payouts SET status = 'RETURNED', returned_at = now(),
          return_proposed_by = gen_random_uuid(), return_approved_by = gen_random_uuid(),
          return_evidence_reference = 'BANK-RETURN-9',
          return_ledger_transaction_id = ledger_transaction_id, version = version + 1
        WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/cash payout is not returned/);
    expect(await statement(s.id)).toMatchObject({ paidMinor: 10_000n });
  });

  it('only the holder of the lease writes a check back, and a recheck never takes a held lease', async () => {
    const o = await owed(21_000n);
    const { id } = await processing(o, 21_000n);
    fake.inject('TIMEOUT_AFTER_ACCEPTANCE');
    await execute(id);
    const c = await prisma.settlementPayoutCase.findFirstOrThrow({
      where: { payoutId: id, kind: 'UNKNOWN_OUTCOME' },
    });
    const holder = randomUUID();
    await prisma.settlementPayoutCase.update({
      where: { id: c.id },
      data: { leaseToken: holder, leaseUntil: new Date(Date.now() + 60_000) },
    });
    await reconciliation.check(
      { id: c.id, payoutId: id, kind: c.kind, token: randomUUID() },
      new Date(Date.now() + HOUR),
    );
    const afterStale = await prisma.settlementPayoutCase.findUniqueOrThrow({ where: { id: c.id } });
    expect(afterStale).toMatchObject({ checks: 0, leaseToken: holder });

    await inTx((tx) => reconciliation.recheck(tx, { payoutId: id }, user()));
    expect(
      await prisma.settlementPayoutCase.findUniqueOrThrow({ where: { id: c.id } }),
    ).toMatchObject({ leaseToken: holder });
  });

  it('holds a provider payout while its statement waits, before the request and before the call (D-074l)', async () => {
    const o = await owed(1_000n);
    const setWait = (payoutWaitDays: number) =>
      ordering(world).setPolicy(finance, 'settlement.merchant_schedule', 'MARKET', o.m.id, {
        frequency: 'WEEKLY',
        weekday: 6,
        cutoffLocalTime: '00:00',
        timeZone: 'Asia/Aden',
        generationDelayMinutes: 60,
        payoutWaitDays,
      });
    const approved = await prepare(terms(o, 400n));
    await approve(approved);
    const queued = await processing(o, 600n);
    await setWait(3);

    await expect(requestExecution(approved)).rejects.toMatchObject({
      code: 'PAYOUT_WAITING_PERIOD',
    });
    expect((await payout(approved)).status).toBe('APPROVED');
    // Asked for, not yet called: held, nothing marked as sent.
    expect(await execute(queued.id)).toBe('HELD');
    expect(await payout(queued.id)).toMatchObject({ status: 'PROCESSING', providerCallAt: null });
    await provider.requeueHeld();
    expect(await execute(queued.id)).toBe('HELD');

    await setWait(0);
    expect(await execute(queued.id)).toBe('CALLED');
    expect((await payout(queued.id)).providerCallAt).not.toBeNull();
  });
});
