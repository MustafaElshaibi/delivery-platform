import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import { AppModule } from '../../src/app.module.js';
import { parseEnv } from '../../src/config/env.js';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { DatabaseIdentityReader } from '../../src/modules/outgoing-money/application/database-identity.reader.js';
import { OutgoingMoneyGate } from '../../src/modules/outgoing-money/application/outgoing-money-gate.service.js';
import { OutgoingMoneyService } from '../../src/modules/outgoing-money/application/outgoing-money.service.js';
import { RefundBackfillService } from '../../src/modules/payments/application/refund-backfill.service.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PayoutProviderService } from '../../src/modules/settlement/application/payout-provider.service.js';
import { PAYOUT_PROVIDER } from '../../src/modules/settlement/application/payout-provider.token.js';
import { PayoutService } from '../../src/modules/settlement/application/payout.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import type { FakeSandboxPayoutAdapter } from '../../src/modules/settlement/infrastructure/fake-sandbox-payout.adapter.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import type { Auth } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import { resetOutgoingMoney, withOwner } from '../helpers/outgoing-money.js';

/**
 * T-PAYMENT-008 (ADR-0043): refunds and payouts leave through a provider only while the gate is
 * open, against real PostgreSQL with the fake sandbox providers. Only the identity reader is
 * replaced, through DI, to stand for a restored database or an unreadable one.
 */
class SwitchableIdentity extends DatabaseIdentityReader {
  other: string | null = null;
  failing = false;

  override async read(tx: TransactionClient): Promise<string> {
    // A real failing statement, so the caller's transaction is aborted as it would be.
    if (this.failing) await tx.$queryRaw`SELECT 1 / 0`;
    return this.other ?? super.read(tx);
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const user = () => ({ userId: randomUUID() });
const EVIDENCE = 'Provider report 1-22 Dec compared with refunds and payouts: no difference.';
const CAUSES = ['unconfirmed', 'changed', 'manual', 'undeterminable'] as const;
type Cause = (typeof CAUSES)[number];
const CODES: Record<Cause, string> = {
  unconfirmed: 'DATABASE_IDENTITY_UNCONFIRMED',
  changed: 'DATABASE_IDENTITY_CHANGED',
  manual: 'MANUAL_HOLD',
  undeterminable: 'STATE_UNDETERMINABLE',
};

describe('Hold on outgoing provider money (real PostgreSQL, fake sandbox providers)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let w: OnlineWorld;
  let gate: OutgoingMoneyGate;
  let outgoing: OutgoingMoneyService;
  const identity = () => app.get(DatabaseIdentityReader) as SwitchableIdentity;
  let execution: RefundExecutionService;
  let backfill: RefundBackfillService;
  let payouts: PayoutService;
  let provider: PayoutProviderService;
  let fakePayouts: FakeSandboxPayoutAdapter;
  let finance: Auth;
  const refundCalls: string[] = [];
  const previous = {
    PAYMENT_PROVIDER: process.env.PAYMENT_PROVIDER,
    PAYOUT_PROVIDER: process.env.PAYOUT_PROVIDER,
    PAYMENT_RETURN_BASE_URL: process.env.PAYMENT_RETURN_BASE_URL,
  };

  beforeAll(async () => {
    await resetOutgoingMoney();
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYOUT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(DatabaseIdentityReader)
      .useClass(SwitchableIdentity)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    prisma = app.get(PrismaService);
    w = await onlineWorld(app);
    gate = app.get(OutgoingMoneyGate);
    outgoing = app.get(OutgoingMoneyService);
    execution = app.get(RefundExecutionService);
    backfill = app.get(RefundBackfillService);
    payouts = app.get(PayoutService);
    provider = app.get(PayoutProviderService);
    fakePayouts = app.get<FakeSandboxPayoutAdapter>(PAYOUT_PROVIDER);
    finance = await w.world.staff('FINANCE');
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
    const refund = w.fake.refund.bind(w.fake);
    w.fake.refund = (input) => {
      refundCalls.push(input.refundId);
      return refund(input);
    };
  });

  beforeEach(async () => {
    identity().other = null;
    identity().failing = false;
    asEnvironment(null);
    await resetOutgoingMoney();
  });

  afterAll(async () => {
    await resetOutgoingMoney();
    await w.cleanup();
    await app.close();
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  });

  // ── the gate's side ─────────────────────────────────────────────────────────

  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) =>
    prisma.$transaction(work, { maxWait: 10_000, timeout: 60_000 });

  /** Only the gate sees the other environment (the fake providers refuse production). */
  let realEnv: Record<string, unknown> | undefined;
  function asEnvironment(name: 'production' | 'staging' | null) {
    const target = gate as unknown as { env: Record<string, unknown> };
    realEnv ??= target.env;
    target.env = name ? { ...realEnv, NODE_ENV: name } : realEnv!;
  }

  const hold = (actor = user()) => inTx((tx) => outgoing.place(tx, 'Checking a restore', actor));
  const propose = async (actor = user()) => {
    await inTx((tx) => outgoing.proposeRelease(tx, EVIDENCE, actor));
    return prisma.outgoingMoneyReleaseProposal.findFirstOrThrow({ where: { decision: null } });
  };
  async function release() {
    const proposal = await propose();
    await inTx((tx) => outgoing.approve(tx, proposal.id, user()));
    return proposal;
  }
  async function confirmThisDatabase() {
    await hold();
    await release();
  }

  /** Holds for one cause; `open` undoes it the way the running system would. */
  async function holdBy(cause: Cause) {
    if (cause === 'unconfirmed') {
      asEnvironment('production');
      return { open: async () => void (await release()) };
    }
    if (cause === 'changed') {
      await confirmThisDatabase();
      identity().other = '1:2:3';
      return { open: async () => void (await release()) };
    }
    if (cause === 'manual') {
      await hold();
      return { open: async () => void (await release()) };
    }
    identity().failing = true;
    return {
      open: async () => {
        identity().failing = false;
      },
    };
  }

  // ── refunds ─────────────────────────────────────────────────────────────────

  const refundRow = (id: string) => prisma.refund.findUniqueOrThrow({ where: { id } });
  const callsFor = (id: string) => refundCalls.filter((c) => c === id).length;

  /** A paid order the store rejected: its automatic refund waits (REQUESTED). */
  async function requestedRefund() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');
    await inTx((tx) =>
      app.get(OrderLifecycle).apply(tx, {
        orderId,
        to: 'REJECTED',
        actor: { type: 'MERCHANT', id: null },
        reasonCode: 'STORE_BUSY',
      }),
    );
    return prisma.refund.findFirstOrThrow({ where: { payment: { orderId } } });
  }

  const ageRefund = (id: string) =>
    withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(
        `UPDATE refunds SET updated_at = '2000-01-01', processing_started_at =
           CASE WHEN processing_started_at IS NULL THEN NULL ELSE timestamptz '2000-01-01' END
         WHERE id = $1`,
        [id],
      );
      await db.query('COMMIT');
    });
  const requeued = (aggregateId: string, eventType: string) =>
    prisma.outboxMessage.count({ where: { aggregateId, eventType } });

  describe('refunds', () => {
    it.each(CAUSES)('held (%s): nothing sent; sent exactly once after release', async (cause) => {
      const refund = await requestedRefund();
      const held = await holdBy(cause);
      expect((await gate.peek()).causes).toEqual([CODES[cause]]);

      expect(await execution.execute(refund.id)).toBe('HELD');
      expect(await execution.execute(refund.id)).toBe('HELD');
      expect(callsFor(refund.id)).toBe(0);
      expect(await refundRow(refund.id)).toMatchObject({
        status: 'REQUESTED',
        version: refund.version,
      });
      // The sweeper queues nothing while held.
      await ageRefund(refund.id);
      const before = await requeued(refund.id, 'refund.requested');
      await backfill.requeueStale();
      expect(await requeued(refund.id, 'refund.requested')).toBe(before);

      await held.open();
      await backfill.requeueStale();
      expect(await requeued(refund.id, 'refund.requested')).toBe(before + 1);
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(await execution.execute(refund.id)).toBe('SKIPPED');
      expect(callsFor(refund.id)).toBe(1);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'SUCCEEDED' });
    });

    it('never holds a customer payment: checkout and capture work while held', async () => {
      await hold();
      // The helper orders, checks out, pays and reads the capture back before the order closes.
      const refund = await requestedRefund();
      const attempt = await prisma.paymentAttempt.findUniqueOrThrow({
        where: { id: refund.attemptId! },
      });
      expect(attempt).toMatchObject({ status: 'CAPTURED' });
    });

    it('a redelivery of a PROCESSING refund makes no call, and still ages to UNKNOWN', async () => {
      const refund = await requestedRefund();
      execution.afterProviderCall = async () => {
        throw new Error('CRASH');
      };
      await expect(execution.execute(refund.id)).rejects.toThrow('CRASH');
      execution.afterProviderCall = undefined;
      await hold();
      expect(await execution.execute(refund.id)).toBe('HELD');
      expect(callsFor(refund.id)).toBe(1);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'PROCESSING' });
      await ageRefund(refund.id);
      expect(await execution.execute(refund.id)).toBe('UNKNOWN');
      expect(callsFor(refund.id)).toBe(1);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'UNKNOWN' });
    });

    it('a hold waits for a call being prepared, and no call starts after it returns', async () => {
      const first = await requestedRefund();
      const second = await requestedRefund();
      const allows = gate.allows.bind(gate);
      let reached!: () => void;
      let proceed!: () => void;
      const paused = new Promise<void>((done) => (reached = done));
      const resume = new Promise<void>((done) => (proceed = done));
      gate.allows = async (tx) => {
        const answer = await allows(tx);
        reached();
        await resume;
        return answer;
      };
      try {
        const running = execution.execute(first.id);
        await paused;
        let placed = false;
        const placing = hold().then(() => (placed = true));
        await sleep(500);
        expect(placed).toBe(false);
        proceed();
        await placing;
        // Prepared before the hold: it finishes and is recorded.
        expect(await running).toBe('EXECUTED');
      } finally {
        gate.allows = allows;
      }
      expect(await execution.execute(second.id)).toBe('HELD');
      expect(callsFor(first.id)).toBe(1);
      expect(callsFor(second.id)).toBe(0);
    });

    it('a preparation that meets an uncommitted hold waits for it and is held', async () => {
      const refund = await requestedRefund();
      let commit!: () => void;
      let placed!: () => void;
      const inPlace = new Promise<void>((done) => (placed = done));
      const resume = new Promise<void>((done) => (commit = done));
      const placing = inTx(async (tx) => {
        await outgoing.place(tx, 'Stopping now', user());
        placed();
        await resume;
      });
      await inPlace;
      let answered = false;
      const running = execution.execute(refund.id).finally(() => (answered = true));
      await sleep(500);
      expect(answered).toBe(false);
      commit();
      await placing;
      expect(await running).toBe('HELD');
      expect(callsFor(refund.id)).toBe(0);
    });
  });

  // ── payouts ─────────────────────────────────────────────────────────────────

  async function processingPayout() {
    const market = await prisma.market.create({
      data: {
        code: `om-${randomUUID().replaceAll('-', '')}`,
        name: 'Outgoing money integration',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
        status: 'INACTIVE',
      },
    });
    await ordering(w.world).setPolicy(finance, 'settlement.payouts', 'MARKET', market.id, {
      methods: ['PROVIDER'],
      proposalExpiryHours: 72,
      feeBearer: 'PLATFORM',
    });
    const partyId = randomUUID();
    const ledger = app.get(LedgerService);
    await inTx(async (tx) => {
      const account = (code: string, ownerType: 'PLATFORM' | 'MERCHANT', ownerId: string | null) =>
        ledger.ensureAccount(tx, {
          code,
          ownerType,
          ownerId,
          marketId: market.id,
          currency: 'YER',
          normalSide: code === 'platform_cash' ? 'DEBIT' : 'CREDIT',
        });
      const cash = await account('platform_cash', 'PLATFORM', null);
      const payable = await account('merchant_payable', 'MERCHANT', partyId);
      await ledger.post(tx, {
        kind: 'test.settlement',
        sourceType: 'settlement_test',
        sourceId: randomUUID(),
        marketId: market.id,
        lines: [
          { accountId: cash.id, direction: 'DEBIT', currency: 'YER', amountMinor: 9_000n },
          { accountId: payable.id, direction: 'CREDIT', currency: 'YER', amountMinor: 9_000n },
        ],
      });
    });
    await sleep(5);
    await app.get(StatementBuilderService).requestManualRun({
      marketId: market.id,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const statementId = (
      await prisma.settlementStatement.findFirstOrThrow({
        where: { partyId },
        select: { id: true },
      })
    ).id;
    for (const step of ['submit', 'approve'] as const) {
      const s = await prisma.settlementStatement.findUniqueOrThrow({
        where: { id: statementId },
        select: { version: true, contentHash: true },
      });
      await app.get(StatementApprovalService)[step]({
        statementId,
        actorId: randomUUID(),
        expectedVersion: s.version,
        expectedHash: s.contentHash,
      });
    }
    const destinations = app.get(PayoutDestinationService);
    const destinationId = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId: market.id,
          method: 'PROVIDER',
          details: { name: 'Holder', bankName: 'Bank', accountNumber: 'ACCT99887766' },
        },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, destinationId, user()));
    const id = await inTx((tx) =>
      payouts.prepare(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId: market.id,
          method: 'PROVIDER',
          destinationId,
          amountMinor: 9_000n,
        },
        user(),
      ),
    );
    const read = () => prisma.settlementPayout.findUniqueOrThrow({ where: { id } });
    const prepared = await read();
    await inTx((tx) =>
      payouts.approve(
        tx,
        { payoutId: id, expectedVersion: prepared.version, expectedHash: prepared.approvalHash },
        user(),
      ),
    );
    const approved = await read();
    await inTx((tx) =>
      provider.requestExecution(tx, { payoutId: id, expectedVersion: approved.version }, user()),
    );
    return { id, read, key: `payout:${id}` };
  }
  const heldSends = (payoutId: string) =>
    prisma.settlementPayoutHeldSend.count({ where: { payoutId } });

  describe('payouts', () => {
    it.each(CAUSES)('held (%s): nothing sent; sent exactly once after release', async (cause) => {
      const p = await processingPayout();
      const held = await holdBy(cause);
      expect(await provider.execute(p.id)).toBe('HELD');
      expect(await provider.execute(p.id)).toBe('HELD');
      expect(fakePayouts.initiateCount(p.key)).toBe(0);
      expect(await p.read()).toMatchObject({ status: 'PROCESSING', providerCallAt: null });
      expect(await heldSends(p.id)).toBe(1);
      const before = await requeued(p.id, 'payout.execute_requested');
      expect(await provider.requeueHeld()).toBe(0);

      await held.open();
      expect(await provider.requeueHeld()).toBe(1);
      expect(await provider.requeueHeld()).toBe(0);
      expect(await requeued(p.id, 'payout.execute_requested')).toBe(before + 1);
      expect(await provider.execute(p.id)).toBe('CALLED');
      expect(await provider.execute(p.id)).toBe('SKIPPED');
      expect(fakePayouts.initiateCount(p.key)).toBe(1);
    });

    it('a payout already marked as sent is not called again while held, nor queued after', async () => {
      const p = await processingPayout();
      provider.beforeProviderCall = async () => {
        throw new Error('CRASH');
      };
      await expect(provider.execute(p.id)).rejects.toThrow('CRASH');
      provider.beforeProviderCall = undefined;
      await hold();
      expect(await provider.execute(p.id)).toBe('HELD');
      expect(fakePayouts.initiateCount(p.key)).toBe(0);
      expect(await heldSends(p.id)).toBe(0);
      await release();
      expect(await provider.requeueHeld()).toBe(0);
      expect(await p.read()).toMatchObject({ status: 'PROCESSING' });
    });

    it('a hold waits for a payout being prepared, and no send starts after it returns', async () => {
      const first = await processingPayout();
      const second = await processingPayout();
      const allows = gate.allows.bind(gate);
      let reached!: () => void;
      let proceed!: () => void;
      const paused = new Promise<void>((done) => (reached = done));
      const resume = new Promise<void>((done) => (proceed = done));
      let asked = 0;
      gate.allows = async (tx) => {
        const answer = await allows(tx);
        // The second question is asked by the transaction that marks the call.
        if (++asked === 2) {
          reached();
          await resume;
        }
        return answer;
      };
      try {
        const running = provider.execute(first.id);
        await paused;
        let placed = false;
        const placing = hold().then(() => (placed = true));
        await sleep(500);
        expect(placed).toBe(false);
        proceed();
        await placing;
        expect(await running).toBe('CALLED');
      } finally {
        gate.allows = allows;
      }
      expect(await provider.execute(second.id)).toBe('HELD');
      expect(fakePayouts.initiateCount(first.key)).toBe(1);
      expect(fakePayouts.initiateCount(second.key)).toBe(0);
    });
  });

  // ── nothing that might be a repeat is sent before the provider was asked ─────

  type Row = { readonly table: string; readonly id: string; readonly row: string };
  const snapshot = (table: string, id: string): Promise<Row> =>
    withOwner(async (db) => {
      const { rows } = await db.query<{ row: string }>(
        `SELECT to_jsonb(t)::text AS row FROM ${table} t WHERE id = $1`,
        [id],
      );
      return { table, id, row: rows[0]!.row };
    });
  /** What restoring those rows alone does: they are as they were, the provider is not. */
  const putBack = (...saved: Row[]) =>
    withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      for (const { table, id, row } of saved) {
        const { rows } = await db.query<{ cols: string }>(
          `SELECT string_agg(quote_ident(column_name), ', ') AS cols FROM information_schema.columns
            WHERE table_name = $1 AND is_generated = 'NEVER'`,
          [table],
        );
        const cols = rows[0]!.cols;
        await db.query(
          `UPDATE ${table} SET (${cols}) =
             (SELECT ${cols} FROM jsonb_populate_record(NULL::${table}, $2::jsonb))
           WHERE id = $1`,
          [id, row],
        );
      }
      await db.query('COMMIT');
    });
  /** Past the provider's key window (payments.reconciliation, one hour by default). */
  const makeOld = (id: string) =>
    withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query("UPDATE refunds SET created_at = now() - interval '2 hours' WHERE id = $1", [
        id,
      ]);
      await db.query('COMMIT');
    });

  /** Replaces one method of a fake provider for the length of one test. */
  const restorers: (() => void)[] = [];
  function replace<T extends object, K extends keyof T>(target: T, key: K, value: T[K]) {
    const original = target[key];
    target[key] = value;
    restorers.push(() => (target[key] = original));
  }
  afterEach(() => {
    for (const restore of restorers.splice(0).reverse()) restore();
  });

  /** Lets `parties` callers through only once all of them have arrived. */
  function barrier(parties: number) {
    let arrived = 0;
    let open!: () => void;
    const opened = new Promise<void>((done) => (open = done));
    return async () => {
      if (++arrived >= parties) open();
      await opened;
    };
  }

  const lookups: string[] = [];
  function countLookups() {
    lookups.length = 0;
    const ask = w.fake.refundStatus.bind(w.fake);
    replace(w.fake, 'refundStatus', (input) => {
      lookups.push(input.refundId);
      return ask(input);
    });
  }
  const providerHas = (id: string) =>
    w.fake.providerRefunds().filter((r) => r.refundId === id).length;
  const statusCalls = (key: string) =>
    fakePayouts.calls.filter((c) => c.op === 'status' && c.key === key).length;

  describe('refunds: asked before a send that might be a repeat', () => {
    it('a young refund makes no lookup', async () => {
      const refund = await requestedRefund();
      countLookups();
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(lookups).toEqual([]);
      expect(callsFor(refund.id)).toBe(1);
    });

    it.each([
      ['succeeded', undefined, 'SUCCEEDED'],
      ['pending', 'pending', 'PROCESSING'],
      ['failed', 'pending', 'FAILED'],
    ] as const)(
      'executed, then the row put back (%s at the provider): no second call',
      async (at, scenario, status) => {
        const refund = await requestedRefund();
        await makeOld(refund.id);
        const saved = [
          await snapshot('refunds', refund.id),
          await snapshot('payment_attempts', refund.attemptId!),
        ];
        if (scenario) w.fake.setRefundScenario(refund.id, scenario);
        expect(await execution.execute(refund.id)).toBe('EXECUTED');
        // The provider fails it later; this database never heard before it was put back.
        if (at === 'failed') w.fake.settleRefund(`fake-re:${refund.id}`, 'FAILED');
        expect(await refundRow(refund.id)).toMatchObject({
          status: at === 'failed' ? 'PROCESSING' : status,
        });
        await putBack(...saved);
        expect(await refundRow(refund.id)).toMatchObject({
          status: 'REQUESTED',
          providerRefundRef: null,
        });

        countLookups();
        expect(await execution.execute(refund.id)).toBe('EXECUTED');
        expect(await execution.execute(refund.id)).toBe('SKIPPED');
        expect(lookups).toEqual([refund.id]);
        expect(callsFor(refund.id)).toBe(1);
        expect(providerHas(refund.id)).toBe(1);
        expect(await refundRow(refund.id)).toMatchObject({ status });
        expect(
          await prisma.paymentTransition.count({
            where: { subjectId: refund.id, reasonCode: 'FOUND_AT_PROVIDER' },
          }),
        ).toBe(1);
      },
    );

    it('only the refund row put back, its counters not: refused, and still no second call', async () => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      const saved = await snapshot('refunds', refund.id);
      await execution.execute(refund.id);
      await putBack(saved);
      await expect(execution.execute(refund.id)).rejects.toThrow();
      expect(callsFor(refund.id)).toBe(1);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'REQUESTED' });
    });

    it('not found: sent once', async () => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      countLookups();
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(await execution.execute(refund.id)).toBe('SKIPPED');
      expect(lookups).toEqual([refund.id]);
      expect(callsFor(refund.id)).toBe(1);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'SUCCEEDED' });
    });

    it.each([
      ['unknown', async () => ({ kind: 'UNKNOWN' as const, code: 'TIMEOUT' })],
      ['incomplete list', async () => ({ kind: 'UNKNOWN' as const, code: 'INCOMPLETE_LIST' })],
      ['unsupported', async () => ({ kind: 'UNSUPPORTED' as const })],
      [
        'a throwing adapter',
        async () => {
          throw new Error('DOWN');
        },
      ],
    ])('%s: not sent; sent once after the provider answers', async (_, answer) => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      const ask = w.fake.refundStatus;
      w.fake.refundStatus = answer;
      try {
        expect(await execution.execute(refund.id)).toBe('UNCONFIRMED');
        expect(await execution.execute(refund.id)).toBe('UNCONFIRMED');
      } finally {
        w.fake.refundStatus = ask;
      }
      expect(callsFor(refund.id)).toBe(0);
      expect(await refundRow(refund.id)).toMatchObject({
        status: 'REQUESTED',
        version: refund.version,
      });
      // It stays in the waiting work staff see, and the sweeper brings it back.
      expect((await outgoing.view()).refundsWaiting).toBeGreaterThan(0);
      await ageRefund(refund.id);
      const before = await requeued(refund.id, 'refund.requested');
      await backfill.requeueStale();
      expect(await requeued(refund.id, 'refund.requested')).toBe(before + 1);
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(callsFor(refund.id)).toBe(1);
    });

    it('held for longer than the window, then released: looked up and sent once', async () => {
      const refund = await requestedRefund();
      await hold();
      await makeOld(refund.id);
      countLookups();
      expect(await execution.execute(refund.id)).toBe('HELD');
      expect(lookups).toEqual([]);
      await release();
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(lookups).toEqual([refund.id]);
      expect(callsFor(refund.id)).toBe(1);
    });

    it('a hold placed between the lookup and the call: held', async () => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      const ask = w.fake.refundStatus.bind(w.fake);
      replace(w.fake, 'refundStatus', async (input) => {
        const answer = await ask(input);
        await hold();
        return answer;
      });
      expect(await execution.execute(refund.id)).toBe('HELD');
      expect(callsFor(refund.id)).toBe(0);
      expect(await refundRow(refund.id)).toMatchObject({ status: 'REQUESTED' });
    });

    it('two workers at the same time: one provider refund', async () => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      const both = barrier(2);
      const ask = w.fake.refundStatus.bind(w.fake);
      replace(w.fake, 'refundStatus', async (input) => {
        const answer = await ask(input);
        await both();
        return answer;
      });
      const results = await Promise.all([
        execution.execute(refund.id),
        execution.execute(refund.id),
      ]);
      expect([...results].sort()).toEqual(['EXECUTED', 'SKIPPED']);
      expect(callsFor(refund.id)).toBe(1);
      expect(providerHas(refund.id)).toBe(1);
    });

    it.each([
      ['amount', { amountMinor: 1n, currency: null }],
      ['currency', { amountMinor: null, currency: 'USD' }],
    ])('found with a different %s: the mismatch case, never a success', async (_, differs) => {
      const refund = await requestedRefund();
      await makeOld(refund.id);
      replace(w.fake, 'refundStatus', async () => ({
        kind: 'SUCCEEDED',
        providerRefundRef: `re_other_${refund.id}`,
        amountMinor: differs.amountMinor ?? refund.amountMinor,
        currency: differs.currency ?? refund.currency,
        livemode: false,
      }));
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
      expect(await refundRow(refund.id)).toMatchObject({ status: 'PROCESSING', settledAt: null });
      const found = await prisma.paymentReconciliationCase.findFirstOrThrow({
        where: { subjectId: refund.id },
      });
      expect(JSON.stringify(found.evidence)).toContain('REFUND_EVIDENCE_MISMATCH');
      // A redelivery never calls: the refund is past the window from its creation.
      expect(await execution.execute(refund.id)).toBe('UNKNOWN');
      expect(callsFor(refund.id)).toBe(0);
    });
  });

  describe('payouts: asked before every send', () => {
    it.each([
      ['accepted', 'PROCESSING'],
      ['succeeded', 'SUCCEEDED'],
      ['failed', 'FAILED'],
    ] as const)(
      'executed, then the row put back (%s at the provider): no second call',
      async (at, status) => {
        const p = await processingPayout();
        const saved = await snapshot('settlement_payouts', p.id);
        expect(await provider.execute(p.id)).toBe('CALLED');
        if (at === 'succeeded') fakePayouts.settle(p.key);
        if (at === 'failed') fakePayouts.fail(p.key);
        await putBack(saved);
        expect(await p.read()).toMatchObject({ providerCallAt: null, providerRef: null });

        expect(await provider.execute(p.id)).toBe('FOUND');
        expect(await provider.execute(p.id)).toBe('SKIPPED');
        expect(fakePayouts.initiateCount(p.key)).toBe(1);
        const after = await p.read();
        expect(after).toMatchObject({ status });
        expect(after.providerCallAt).not.toBeNull();
        expect(
          await prisma.auditLog.count({
            where: { resourceId: p.id, action: 'settlement.payout_found_at_provider' },
          }),
        ).toBe(1);
      },
    );

    it('not found: asked once, sent once', async () => {
      const p = await processingPayout();
      expect(await provider.execute(p.id)).toBe('CALLED');
      expect(statusCalls(p.key)).toBe(1);
      expect(fakePayouts.initiateCount(p.key)).toBe(1);
    });

    it.each(['unknown', 'a throwing adapter'] as const)(
      '%s: not sent, queued no sooner than the interval, sent once after an answer',
      async (kind) => {
        const p = await processingPayout();
        const ask = fakePayouts.status.bind(fakePayouts);
        replace(fakePayouts, 'status', async (input) => {
          if (kind === 'unknown') return { kind: 'UNKNOWN', code: 'INCOMPLETE_LIST' };
          void input;
          throw new Error('DOWN');
        });
        expect(await provider.execute(p.id)).toBe('UNCONFIRMED');
        expect(await p.read()).toMatchObject({ status: 'PROCESSING', providerCallAt: null });
        expect(await heldSends(p.id)).toBe(1);
        expect(await provider.requeueHeld()).toBe(0);
        expect((await outgoing.view()).payoutsWaiting).toBeGreaterThan(0);
        fakePayouts.status = ask;
        await withOwner((db) =>
          db.query(
            "UPDATE settlement_payout_held_sends SET held_at = now() - interval '1 second' WHERE payout_id = $1",
            [p.id],
          ),
        );
        expect(await provider.requeueHeld()).toBe(1);
        expect(await provider.execute(p.id)).toBe('CALLED');
        expect(fakePayouts.initiateCount(p.key)).toBe(1);
      },
    );

    it('a hold placed between the lookup and the call: held, then sent once', async () => {
      const p = await processingPayout();
      const ask = fakePayouts.status.bind(fakePayouts);
      replace(fakePayouts, 'status', async (input) => {
        const answer = await ask(input);
        await hold();
        return answer;
      });
      expect(await provider.execute(p.id)).toBe('HELD');
      expect(fakePayouts.initiateCount(p.key)).toBe(0);
      expect(await heldSends(p.id)).toBe(1);
      fakePayouts.status = ask;
      await release();
      expect(await provider.requeueHeld()).toBe(1);
      expect(await provider.execute(p.id)).toBe('CALLED');
      expect(fakePayouts.initiateCount(p.key)).toBe(1);
    });

    it('two workers at the same time: one provider payout, one call', async () => {
      const p = await processingPayout();
      const both = barrier(2);
      const ask = fakePayouts.status.bind(fakePayouts);
      replace(fakePayouts, 'status', async (input) => {
        const answer = await ask(input);
        await both();
        return answer;
      });
      const results = await Promise.all([provider.execute(p.id), provider.execute(p.id)]);
      expect([...results].sort()).toEqual(['CALLED', 'SKIPPED']);
      expect(fakePayouts.initiateCount(p.key)).toBe(1);
    });

    it.each([
      ['amount', 8_999n, 'YER'],
      ['currency', 9_000n, 'USD'],
    ] as const)(
      'found with a different %s: the mismatch case, never a success',
      async (_, amountMinor, currency) => {
        const p = await processingPayout();
        replace(fakePayouts, 'status', async () => ({
          kind: 'SUCCEEDED',
          providerRef: `fkpo_other_${p.id}`,
          amountMinor,
          currency,
        }));
        expect(await provider.execute(p.id)).toBe('FOUND');
        expect(await p.read()).toMatchObject({ status: 'PROCESSING', ledgerTransactionId: null });
        expect(
          await prisma.settlementPayoutCase.count({
            where: { payoutId: p.id, kind: 'AMOUNT_MISMATCH' },
          }),
        ).toBe(1);
        expect(await provider.execute(p.id)).toBe('SKIPPED');
        expect(fakePayouts.initiateCount(p.key)).toBe(0);
      },
    );

    const retireDestination = (payoutId: string) =>
      withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(
          `UPDATE payout_destinations SET status = 'RETIRED', closed_by = gen_random_uuid(), closed_at = now()
            WHERE id = (SELECT destination_id FROM settlement_payouts WHERE id = $1)`,
          [payoutId],
        );
        await db.query('COMMIT');
      });

    it('a changed destination cancels only once the provider holds nothing', async () => {
      const paid = await processingPayout();
      const saved = await snapshot('settlement_payouts', paid.id);
      await provider.execute(paid.id);
      await putBack(saved);
      await retireDestination(paid.id);
      expect(await provider.execute(paid.id)).toBe('FOUND');
      expect(await paid.read()).toMatchObject({ status: 'PROCESSING' });

      const unsent = await processingPayout();
      await retireDestination(unsent.id);
      await hold();
      // Held: not cancelled either, because the provider has not been asked.
      expect(await provider.execute(unsent.id)).toBe('HELD');
      expect(await unsent.read()).toMatchObject({ status: 'PROCESSING' });
      await release();
      expect(await provider.execute(unsent.id)).toBe('CANCELLED');
      expect(fakePayouts.initiateCount(unsent.key)).toBe(0);
    });

    it('a provider that cannot be asked by our key sends nothing', async () => {
      const p = await processingPayout();
      replace(fakePayouts, 'capabilities', { ...fakePayouts.capabilities, status: false as true });
      await expect(provider.execute(p.id)).rejects.toThrow('PAYOUT_PROVIDER_ADAPTER_MISSING');
      await expect(processingPayout()).rejects.toMatchObject({
        code: 'PAYOUT_PROVIDER_NOT_AVAILABLE',
      });
      expect(fakePayouts.initiateCount(p.key)).toBe(0);
    });
  });

  // ── the states, four eyes and the database ──────────────────────────────────

  describe('the state', () => {
    it('counts a database nobody confirmed as confirmed only in development and test', async () => {
      expect((await gate.peek()).causes).toEqual([]);
      for (const name of ['production', 'staging'] as const) {
        asEnvironment(name);
        expect((await gate.peek()).causes).toEqual(['DATABASE_IDENTITY_UNCONFIRMED']);
      }
    });

    it('reads the identity as the runtime role', async () => {
      const [role] = await prisma.$queryRaw<{ role: string }[]>`SELECT current_user::text AS role`;
      expect(role!.role).not.toBe('postgres');
      const read = await inTx((tx) => identity().read(tx));
      expect(read).toMatch(/^\d+:\d+:\d+$/);
    });

    it('holds a different identity in test too, and confirms only what was proposed', async () => {
      await confirmThisDatabase();
      identity().other = '1:2:3';
      expect((await gate.peek()).causes).toEqual(['DATABASE_IDENTITY_CHANGED']);
      const proposal = await propose();
      identity().other = '1:3:3';
      await expect(inTx((tx) => outgoing.approve(tx, proposal.id, user()))).rejects.toMatchObject({
        code: 'OUTGOING_IDENTITY_CHANGED',
      });
      // A proposal made for a database that is gone is replaced, not waited for.
      const next = await propose();
      expect(next.id).not.toBe(proposal.id);
      await inTx((tx) => outgoing.approve(tx, next.id, user()));
      expect((await gate.peek()).causes).toEqual([]);
      const view = await outgoing.view();
      expect(view.confirmedFingerprint).toBe(view.currentFingerprint);
      expect(view.activeHolds).toEqual([]);
      expect(view.holds.map((h) => h.kind)).toContain('DATABASE_IDENTITY');
    });

    it('cancels a pending release when somebody stops again, and keeps a rejected one held', async () => {
      await hold();
      await expect(hold()).rejects.toMatchObject({ code: 'OUTGOING_HOLD_ALREADY_ACTIVE' });
      const proposal = await propose();
      await expect(propose()).rejects.toMatchObject({ code: 'OUTGOING_RELEASE_PENDING' });
      await hold();
      await expect(inTx((tx) => outgoing.approve(tx, proposal.id, user()))).rejects.toMatchObject({
        code: 'OUTGOING_NO_PENDING_RELEASE',
      });
      const second = await propose();
      await inTx((tx) =>
        outgoing.reject(tx, { proposalId: second.id, note: 'Not compared' }, user()),
      );
      expect((await gate.peek()).causes).toEqual(['MANUAL_HOLD']);
    });

    it('needs two people, in the service and in the database', async () => {
      const proposer = user();
      await hold(proposer);
      const proposal = await propose(proposer);
      await expect(inTx((tx) => outgoing.approve(tx, proposal.id, proposer))).rejects.toMatchObject(
        { code: 'FOUR_EYES_REQUIRED' },
      );
      await expect(
        inTx((tx) => outgoing.reject(tx, { proposalId: proposal.id, note: 'mine' }, proposer)),
      ).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
      await expect(
        prisma.outgoingMoneyReleaseProposal.update({
          where: { id: proposal.id },
          data: { decision: 'APPROVED', decidedBy: proposer.userId, decidedAt: new Date() },
        }),
      ).rejects.toThrow(/four_eyes|check constraint/i);
      // Neither a hold nor an identity opens without an approved proposal.
      await expect(
        prisma.outgoingMoneyHold.updateMany({
          data: {
            releaseProposalId: proposal.id,
            releaseProposedBy: proposer.userId,
            releaseProposedAt: new Date(),
            releaseEvidence: EVIDENCE,
            releasedBy: randomUUID(),
            releasedAt: new Date(),
            confirmedIdentity: proposal.identity,
          },
        }),
      ).rejects.toThrow(/approved proposal/);
      await expect(
        prisma.confirmedDatabaseIdentity.create({
          data: { identity: proposal.identity, proposalId: proposal.id, confirmedBy: randomUUID() },
        }),
      ).rejects.toThrow(/approved proposal/);
      await expect(prisma.outgoingMoneyHold.deleteMany()).rejects.toThrow(/permission|never/i);
      await expect(prisma.confirmedDatabaseIdentity.deleteMany()).rejects.toThrow(
        /permission|append-only/i,
      );
    });

    it('refuses short evidence in the database', async () => {
      await expect(
        prisma.outgoingMoneyReleaseProposal.create({
          data: { identity: '1:1:1', evidence: 'looked fine', proposedBy: randomUUID() },
        }),
      ).rejects.toThrow(/check constraint|values_check/i);
    });

    it('cannot be released while it cannot be read', async () => {
      await hold();
      identity().failing = true;
      await expect(propose()).rejects.toMatchObject({ code: 'OUTGOING_STATE_UNDETERMINABLE' });
    });
  });

  describe('API', () => {
    const base = '/api/v1/admin/outgoing-money';
    const key = () => ({ 'Idempotency-Key': randomUUID() });

    it('one person stops, two release, and only permitted roles', async () => {
      const ops = await w.world.staff('OPS_ADMIN');
      const other = await w.world.staff('FINANCE');
      const refund = await requestedRefund();
      const held = await w
        .http()
        .post(`${base}/holds`)
        .set(ops)
        .set(key())
        .send({ reason: 'A restore happened' })
        .expect(200);
      expect(held.body.data).toMatchObject({ held: true, causes: ['MANUAL_HOLD'] });
      expect(held.body.data.refundsWaiting).toBeGreaterThanOrEqual(1);
      expect(JSON.stringify(held.body.data)).not.toContain(await inTx((tx) => identity().read(tx)));
      await w
        .http()
        .post(`${base}/release-proposals`)
        .set(ops)
        .set(key())
        .send({ evidence: EVIDENCE })
        .expect(403);
      await w
        .http()
        .post(`${base}/release-proposals`)
        .set(finance)
        .set(key())
        .send({ evidence: 'too short' })
        .expect(400);
      const proposed = await w
        .http()
        .post(`${base}/release-proposals`)
        .set(finance)
        .set(key())
        .send({ evidence: EVIDENCE })
        .expect(200);
      const proposalId = proposed.body.data.pendingProposal.id as string;
      const own = await w
        .http()
        .post(`${base}/release-proposals/approve`)
        .set(finance)
        .set(key())
        .send({ proposalId })
        .expect(403);
      expect(own.body.error.code).toBe('FOUR_EYES_REQUIRED');
      const idempotency = key();
      for (let attempt = 0; attempt < 2; attempt += 1) {
        const released = await w
          .http()
          .post(`${base}/release-proposals/approve`)
          .set(other)
          .set(idempotency)
          .send({ proposalId })
          .expect(200);
        expect(released.body.data.held).toBe(false);
      }
      const view = await w.http().get(base).set(ops).expect(200);
      expect(view.body.data.proposals[0]).toMatchObject({ id: proposalId, decision: 'APPROVED' });
      expect(
        await prisma.auditLog.count({
          where: { resourceId: proposalId, action: { startsWith: 'payments.outgoing_' } },
        }),
      ).toBe(2);
      expect(await execution.execute(refund.id)).toBe('EXECUTED');
    });
  });
});
