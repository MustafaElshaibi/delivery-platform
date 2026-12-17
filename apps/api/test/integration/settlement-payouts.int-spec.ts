import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import pg from 'pg';
import { parseEnv } from '../../src/config/env.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { LedgerService, PostingService } from '../../src/modules/ledger/ledger.public.js';
import { CollectionService } from '../../src/modules/settlement/application/collection.service.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PayoutReadService } from '../../src/modules/settlement/application/payout-read.service.js';
import {
  type PreparePayoutInput,
  PayoutService,
} from '../../src/modules/settlement/application/payout.service.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { PayoutExpiryJob } from '../../src/modules/settlement/infrastructure/payout-expiry.job.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-004 R6 (settlement-lifecycle §5, §6.5–6.7): manual payouts, destinations and
 * collections against real PostgreSQL. Ledger rows are immutable, so each test has its own market.
 */

type Owner = 'PLATFORM' | 'MERCHANT';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const receivableOf = (id: string): Account => ['merchant_receivable', 'MERCHANT', id];
const DEBIT_NORMAL = new Set(['platform_cash', 'merchant_receivable']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = () => ({ userId: randomUUID() });
const BANK = { name: 'Test Holder', bankName: 'Test Bank', accountNumber: 'ACCT99887766' };

describe('Settlement payouts and collections (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let builder: StatementBuilderService;
  let approvals: StatementApprovalService;
  let invariant: SettlementInvariantService;
  let payouts: PayoutService;
  let destinations: PayoutDestinationService;
  let collections: CollectionService;
  let world: ReturnType<typeof marketplace>;
  let finance: Awaited<ReturnType<ReturnType<typeof marketplace>['staff']>>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    builder = app.get(StatementBuilderService);
    approvals = app.get(StatementApprovalService);
    invariant = app.get(SettlementInvariantService);
    payouts = app.get(PayoutService);
    destinations = app.get(PayoutDestinationService);
    collections = app.get(CollectionService);
    world = marketplace(app);
    finance = await world.staff('FINANCE');
  });
  afterAll(async () => {
    await app.close();
  });

  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) => prisma.$transaction(work);

  /** A market with bank and cash payouts enabled. */
  async function market() {
    const m = await prisma.market.create({
      data: {
        code: `po-${randomUUID().replaceAll('-', '')}`,
        name: 'Settlement payout integration',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
        status: 'INACTIVE',
      },
    });
    await ordering(world).setPolicy(finance, 'settlement.payouts', 'MARKET', m.id, {
      methods: ['BANK_TRANSFER', 'CASH'],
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
    prisma.settlementStatement.findUniqueOrThrow({
      where: { id },
      omit: { periodStart: true },
    });
  const payout = (id: string) => prisma.settlementPayout.findUniqueOrThrow({ where: { id } });
  const statementsOf = (partyId: string) =>
    prisma.settlementStatement.findMany({
      where: { partyId },
      orderBy: { id: 'asc' },
      omit: { periodStart: true },
    });

  async function consistent(marketId: string) {
    const report = await invariant.check(marketId, 'MERCHANT');
    expect(report.mismatches).toEqual([]);
    expect(report.statementIds).toEqual([]);
  }

  /** Builds and approves; returns the party's newest statement. */
  async function approvedStatement(marketId: string, partyId: string) {
    await sleep(5);
    await builder.requestManualRun({
      marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const id = (await statementsOf(partyId)).at(-1)!.id;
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

  async function destination(
    marketId: string,
    partyId: string,
    method: 'BANK_TRANSFER' | 'CASH' = 'BANK_TRANSFER',
  ) {
    const id = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId,
          method,
          details: method === 'CASH' ? { name: 'Cash Receiver' } : BANK,
        },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, id, user()));
    return id;
  }

  /** A market, a merchant owed `amounts` on one approved statement, and a bank destination. */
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
    method: 'BANK_TRANSFER',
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
  async function send(payoutId: string, actor = user()) {
    const input = { ...(await step(payoutId)), externalReference: 'REF-SENT' };
    return inTx((tx) => payouts.markSent(tx, input, actor));
  }
  async function confirm(payoutId: string, actor = user()) {
    const input = { ...(await step(payoutId)), evidenceReference: 'BANK-LINE-1' };
    return inTx((tx) => payouts.confirm(tx, input, actor));
  }
  async function fail(payoutId: string, actor = user(), now?: Date) {
    const input = { ...(await step(payoutId)), evidenceReference: 'BANK-LINE-2' };
    return inTx((tx) => payouts.reportFailed(tx, input, actor, now));
  }
  async function sent(o: Owed, amountMinor: bigint) {
    const executor = user();
    const id = await prepare(terms(o, amountMinor));
    await approve(id);
    await send(id, executor);
    return { id, executor };
  }
  async function pay(o: Owed, amountMinor: bigint) {
    const { id } = await sent(o, amountMinor);
    await confirm(id);
    return id;
  }
  const settled = (sourceId: string) => prisma.ledgerTransaction.count({ where: { sourceId } });

  it('runs the §4.5 example: partial payout, carry of the rest, the rest paid', async () => {
    const m = await market();
    const partyId = randomUUID();
    await post(m.id, CASH, payableOf(partyId), 208_207n);
    await post(m.id, CASH, payableOf(partyId), 25_000n);
    const s1 = await approvedStatement(m.id, partyId);
    const o = { m, partyId, s: s1, destinationId: await destination(m.id, partyId) };
    expect(s1.payableMinor).toBe(233_207n);
    await consistent(m.id);

    const x1 = await prepare(terms(o, 150_000n));
    // A party sees nothing of a payout until it is sent, then only the mask.
    const seenByParty = () => app.get(PayoutReadService).partyPayouts(s1.id);
    expect(await seenByParty()).toEqual([]);
    expect(await statement(s1.id)).toMatchObject({
      status: 'PAYOUT_PROCESSING',
      reservedMinor: 150_000n,
    });
    await consistent(m.id);
    await approve(x1);
    await send(x1);
    expect(await seenByParty()).toEqual([
      expect.objectContaining({ amountMinor: '150000', maskedDestination: '••••7766' }),
    ]);
    await consistent(m.id);
    await confirm(x1);
    expect(await statement(s1.id)).toMatchObject({
      status: 'PARTIALLY_PAID',
      paidMinor: 150_000n,
      reservedMinor: 0n,
    });
    await consistent(m.id);

    await post(m.id, CASH, payableOf(partyId), 208_207n);
    await post(m.id, payableOf(partyId), CASH, 98_210n);
    await consistent(m.id);
    const s2 = await approvedStatement(m.id, partyId);
    expect(s2).toMatchObject({ periodNetMinor: 109_997n, netMinor: 193_204n });
    expect((await statement(s1.id)).status).toBe('CARRIED_FORWARD');
    await consistent(m.id);

    await pay(o, 193_204n);
    expect((await statement(s2.id)).status).toBe('PAID');
    await consistent(m.id);
  });

  it.each([
    ['equal', 500n, 500n],
    ['unequal', 300n, 700n],
  ])('claims the right debit line per statement (%s amounts)', async (_, first, second) => {
    const o = await owed(first);
    // A live payout keeps S1 from being carried into S2; cancelling it leaves both payable.
    const hold = await prepare(terms(o, 100n));
    await post(o.m.id, CASH, payableOf(o.partyId), second);
    const s2 = await approvedStatement(o.m.id, o.partyId);
    const holdStep = await step(hold);
    await inTx((tx) => payouts.cancel(tx, { ...holdStep, reason: 'not needed' }, user()));
    expect((await statement(o.s.id)).status).toBe('APPROVED');

    const id = await prepare({
      ...terms(o, 0n),
      amountMinor: undefined,
      allocations: [
        { statementId: o.s.id, amountMinor: first },
        { statementId: s2.id, amountMinor: second },
      ],
    });
    await approve(id);
    await send(id);
    await confirm(id);

    const claims = await prisma.settlementEntryClaim.findMany({
      where: { statementId: { in: [o.s.id, s2.id] }, claimType: 'OWN_POSTING' },
    });
    expect(claims.map((c) => c.statementId).sort()).toEqual([o.s.id, s2.id].sort());
    expect(new Set(claims.map((c) => c.ledgerEntryId)).size).toBe(2);
    const entries = await prisma.ledgerEntry.findMany({
      where: { id: { in: claims.map((c) => c.ledgerEntryId) } },
    });
    const amountOf = (statementId: string) => {
      const claim = claims.find((c) => c.statementId === statementId)!;
      return entries.find((e) => e.id === claim.ledgerEntryId)!.amountMinor;
    };
    expect([amountOf(o.s.id), amountOf(s2.id)]).toEqual([first, second]);
    expect((await statement(o.s.id)).status).toBe('PAID');
    expect((await statement(s2.id)).status).toBe('PAID');
    await consistent(o.m.id);
  });

  it('lets only one of two parallel payouts exhaust a statement', async () => {
    const o = await owed(1_000n);
    const results = await Promise.allSettled([
      prepare(terms(o, 1_000n)),
      prepare(terms(o, 1_000n)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect((await statement(o.s.id)).reservedMinor).toBe(1_000n);
  });

  it('refuses over-allocation and foreign allocations in raw SQL', async () => {
    const o = await owed(1_000n);
    const other = await owed(1_000n);
    const raw = (statementId: string, amount: bigint, over: Partial<Owed> = {}) => {
      const t = { ...o, ...over };
      const id = randomUUID();
      return inTx(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO settlement_payouts (id, party_type, party_id, market_id, currency, stream,
            amount_minor, method, destination_id, destination_version, approval_hash,
            prepared_by, expires_at, idempotency_key)
          VALUES (${id}::uuid, 'MERCHANT', ${t.partyId}::uuid, ${t.m.id}::uuid, 'YER',
            'MERCHANT', ${amount}, 'BANK_TRANSFER', ${t.destinationId}::uuid, 1,
            ${'a'.repeat(64)}, ${randomUUID()}::uuid, now() + interval '1 day',
            ${`payout:${id}`})`;
        await tx.$executeRaw`
          INSERT INTO settlement_payout_allocations (payout_id, statement_id, amount_minor)
          VALUES (${id}::uuid, ${statementId}::uuid, ${amount})`;
      });
    };
    await expect(raw(o.s.id, 1_001n)).rejects.toThrow(/settlement_statements_\w*check/);
    // Another party in the same market, and the same party in another market.
    const neighbour = randomUUID();
    await post(o.m.id, CASH, payableOf(neighbour), 100n);
    const sameMarket = await approvedStatement(o.m.id, neighbour);
    await post(other.m.id, CASH, payableOf(o.partyId), 100n);
    const sameParty = await approvedStatement(other.m.id, o.partyId);
    const mismatch = /one party, stream, market and currency/;
    await expect(raw(sameMarket.id, 10n)).rejects.toThrow(mismatch);
    await expect(raw(sameParty.id, 10n)).rejects.toThrow(mismatch);
    // The service refuses the same.
    await expect(
      prepare({
        ...terms(o, 0n),
        amountMinor: undefined,
        allocations: [{ statementId: other.s.id, amountMinor: 10n }],
      }),
    ).rejects.toMatchObject({ code: 'PAYOUT_ALLOCATION_MISMATCH' });
    expect((await statement(o.s.id)).reservedMinor).toBe(0n);
    expect((await statement(other.s.id)).reservedMinor).toBe(0n);
  });

  it('refuses a statement with a pending carry, and a cash amount off the increment', async () => {
    const o = await owed(1_000n);
    const cash = await destination(o.m.id, o.partyId, 'CASH');
    const asCash = (amount: bigint) => ({
      ...terms(o, amount),
      method: 'CASH' as const,
      destinationId: cash,
    });
    await expect(prepare(asCash(150n))).rejects.toMatchObject({ code: 'PAYOUT_CASH_INCREMENT' });
    const inCash = await prepare(asCash(200n));
    await approve(inCash);
    await send(inCash);
    await confirm(inCash);
    await consistent(o.m.id);

    // A draft carrier now holds the remainder.
    await post(o.m.id, CASH, payableOf(o.partyId), 50n);
    await sleep(5);
    await builder.requestManualRun({
      marketId: o.m.id,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    await expect(
      prepare({
        ...terms(o, 0n),
        amountMinor: undefined,
        allocations: [{ statementId: o.s.id, amountMinor: 100n }],
      }),
    ).rejects.toMatchObject({ code: 'PAYOUT_STATEMENT_NOT_PAYABLE' });
  });

  it('keeps four eyes on every pair, in the service and by raw SQL', async () => {
    const o = await owed(1_000n);
    const preparer = user();
    const id = await prepare(terms(o, 400n), preparer);
    await expect(approve(id, preparer)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_payouts SET status = 'APPROVED', approved_by = prepared_by,
          approved_at = now(), version = version + 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_payouts_four_eyes_check/);

    await approve(id);
    const executor = user();
    await send(id, executor);
    await expect(confirm(id, executor)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(fail(id, executor)).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_payouts SET status = 'SUCCEEDED', confirmed_by = executed_by,
          outcome_at = now(), evidence_reference = 'raw', version = version + 1
        WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_payouts_four_eyes_check/);

    const proposer = user();
    const proposed = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId: randomUUID(),
          marketId: o.m.id,
          method: 'BANK_TRANSFER',
          details: BANK,
        },
        proposer,
      ),
    );
    await expect(inTx((tx) => destinations.verify(tx, proposed, proposer))).rejects.toMatchObject({
      code: 'FOUR_EYES_REQUIRED',
    });
    await expect(
      prisma.$executeRaw`
        UPDATE payout_destinations SET status = 'VERIFIED', verified_by = proposed_by,
          verified_at = now() WHERE id = ${proposed}::uuid`,
    ).rejects.toThrow(/payout_destinations_four_eyes_check/);
  });

  it('cancels and releases when the destination changed after approval', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 1_000n));
    await approve(id);
    await inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user()));
    expect(await send(id)).toEqual({ materialChange: true });
    expect(await payout(id)).toMatchObject({
      status: 'CANCELLED',
      failureCode: 'MATERIAL_CHANGE',
    });
    expect(await statement(o.s.id)).toMatchObject({ status: 'APPROVED', reservedMinor: 0n });
  });

  it('expires an undecided proposal and releases its reservation', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 1_000n));
    const owner = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query("SET LOCAL session_replication_role = 'replica'");
      await owner.query(
        "UPDATE settlement_payouts SET expires_at = now() - interval '1 hour' WHERE id = $1",
        [id],
      );
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
    await expect(approve(id)).rejects.toMatchObject({ code: 'PAYOUT_EXPIRED' });
    // The job lives in the worker module; the API app under test does not load it.
    const log = { setContext: () => {}, info: () => {}, error: () => {} };
    const job = new PayoutExpiryJob(payouts, log as unknown as PinoLogger);
    expect(await job.sweep(o.m.id)).toBe(1);
    expect((await payout(id)).status).toBe('EXPIRED');
    expect(await statement(o.s.id)).toMatchObject({ status: 'APPROVED', reservedMinor: 0n });
  });

  it('holds the reservation while unknown and allows a new payout only after failure', async () => {
    const o = await owed(1_000n);
    const { id } = await sent(o, 1_000n);
    const unknown = await step(id);
    await inTx((tx) => payouts.reportUnknown(tx, unknown, user()));
    expect(await statement(o.s.id)).toMatchObject({
      status: 'PAYOUT_UNKNOWN',
      reservedMinor: 1_000n,
    });
    await expect(prepare(terms(o, 1n))).rejects.toMatchObject({ code: 'PAYOUT_OVER_ALLOCATED' });
    await expect(fail(id)).rejects.toMatchObject({ code: 'PAYOUT_OUTCOME_UNKNOWN' });
    await consistent(o.m.id);

    await fail(id, user(), new Date(Date.now() + 40 * 86_400_000));
    expect(await statement(o.s.id)).toMatchObject({
      status: 'PAYOUT_FAILED',
      reservedMinor: 0n,
      paidMinor: 0n,
    });
    expect(await settled(id)).toBe(0);
    await pay(o, 1_000n);
    expect((await statement(o.s.id)).status).toBe('PAID');
    await consistent(o.m.id);
  });

  it('takes no second payout of a statement with an unknown one, even with room left', async () => {
    const o = await owed(1_000n);
    const { id } = await sent(o, 400n);
    const unknown = await step(id);
    await inTx((tx) => payouts.reportUnknown(tx, unknown, user()));
    await expect(
      prepare({
        ...terms(o, 0n),
        amountMinor: undefined,
        allocations: [{ statementId: o.s.id, amountMinor: 100n }],
      }),
    ).rejects.toMatchObject({ code: 'PAYOUT_OUTCOME_UNKNOWN' });
    await expect(
      inTx(async (tx) => {
        const second = randomUUID();
        await tx.$executeRaw`
          INSERT INTO settlement_payouts (id, party_type, party_id, market_id, currency, stream,
            amount_minor, method, destination_id, destination_version, approval_hash,
            prepared_by, expires_at, idempotency_key)
          VALUES (${second}::uuid, 'MERCHANT', ${o.partyId}::uuid, ${o.m.id}::uuid, 'YER',
            'MERCHANT', 100, 'BANK_TRANSFER', ${o.destinationId}::uuid, 1,
            ${'a'.repeat(64)}, ${randomUUID()}::uuid, now() + interval '1 day',
            ${`payout:${second}`})`;
        await tx.$executeRaw`
          INSERT INTO settlement_payout_allocations (payout_id, statement_id, amount_minor)
          VALUES (${second}::uuid, ${o.s.id}::uuid, 100)`;
      }),
    ).rejects.toThrow(/without an unknown payout/);
  });

  it('lets no super admin act as both people', async () => {
    const o = await owed(1_000n);
    const root = await world.superAdmin();
    const call = (path: string, body: object = {}) =>
      world
        .http()
        .post(`/api/v1/admin/settlements/${path}`)
        .set(root)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send(body);
    const proposed = await call('destinations', {
      partyType: 'MERCHANT',
      partyId: randomUUID(),
      marketId: o.m.id,
      method: 'BANK_TRANSFER',
      details: BANK,
    }).expect(201);
    const verified = await call(`destinations/${proposed.body.data.id as string}/verify`);
    expect([verified.status, verified.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    const made = await call('payouts', { ...terms(o, 0n), amountMinor: '100' }).expect(201);
    const own = await call(`payouts/${made.body.data.id as string}/approve`, {
      expectedVersion: made.body.data.version,
      expectedHash: made.body.data.approvalHash,
    });
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
  });

  it('posts once when confirmed twice, in turn or in parallel', async () => {
    const o = await owed(1_000n);
    const first = await sent(o, 400n);
    const input = { ...(await step(first.id)), evidenceReference: 'BANK-LINE-1' };
    const once = () => inTx((tx) => payouts.confirm(tx, input, user()));
    const parallel = await Promise.allSettled([once(), once()]);
    expect(parallel.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    await expect(once()).rejects.toMatchObject({ code: 'PAYOUT_STATE' });
    expect(await settled(first.id)).toBe(1);
    expect((await statement(o.s.id)).paidMinor).toBe(400n);
  });

  it('collects from a merchant who owes: once, claimed, never above the debt', async () => {
    const m = await market();
    const partyId = randomUUID();
    await post(m.id, receivableOf(partyId), CASH, 300n);
    const s = await approvedStatement(m.id, partyId);
    expect(s.receivableMinor).toBe(300n);
    const record = (amountMinor: bigint, actor = user()) =>
      inTx((tx) =>
        collections.record(
          tx,
          { statementId: s.id, amountMinor, channel: 'CASH', externalReference: 'RCPT-1' },
          actor,
        ),
      );
    await expect(record(301n)).rejects.toMatchObject({ code: 'COLLECTION_EXCEEDS_RECEIVABLE' });
    const recorder = user();
    const id = await record(300n, recorder);
    await expect(inTx((tx) => collections.confirm(tx, id, recorder))).rejects.toMatchObject({
      code: 'FOUR_EYES_REQUIRED',
    });
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_collections SET status = 'CONFIRMED', confirmed_by = recorded_by,
          decided_at = now() WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/settlement_collections_four_eyes_check/);

    const confirmers = await Promise.allSettled(
      [user(), user()].map((u) => inTx((tx) => collections.confirm(tx, id, u))),
    );
    expect(confirmers.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await settled(id)).toBe(1);
    // Nothing left to pay or collect (§4.1).
    expect(await statement(s.id)).toMatchObject({ status: 'PAID', collectedMinor: 300n });
    await consistent(m.id);

    // The next statement does not count the receipt again.
    await post(m.id, CASH, payableOf(partyId), 100n);
    const next = await approvedStatement(m.id, partyId);
    expect(next).toMatchObject({ periodNetMinor: 100n, netMinor: 100n });
    await consistent(m.id);
  });

  it('moves no money in production unless the gate is opened', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 1_000n));
    await approve(id);
    const env = { ...parseEnv(process.env), NODE_ENV: 'production' as const };
    const gated = new PayoutService(
      prisma,
      app.get(PostingService),
      app.get(PolicyResolver),
      app.get(OutboxWriter),
      app.get(AuditLogService),
      env,
    );
    const input = { ...(await step(id)), externalReference: 'REF' };
    await expect(inTx((tx) => gated.markSent(tx, input, user()))).rejects.toMatchObject({
      code: 'PAYOUTS_DISABLED',
    });
    expect((await payout(id)).status).toBe('APPROVED');
    const gatedCollections = new CollectionService(
      app.get(PostingService),
      app.get(AuditLogService),
      env,
    );
    await expect(
      inTx((tx) => gatedCollections.confirm(tx, randomUUID(), user())),
    ).rejects.toMatchObject({ code: 'PAYOUTS_DISABLED' });
  });

  it('serves the admin routes and never reveals destination details', async () => {
    const o = await owed(1_000n);
    const [a, b] = [finance, await world.staff('FINANCE')];
    const base = '/api/v1/admin/settlements';
    const seen: unknown[] = [];
    const call = async (auth: typeof a, path: string, body: object = {}, key?: string) => {
      const res = await world
        .http()
        .post(`${base}/${path}`)
        .set(auth)
        .set('Idempotency-Key', key ?? `k-${randomUUID()}`)
        .send(body);
      seen.push(res.body);
      return res;
    };

    const proposal = {
      partyType: 'MERCHANT',
      partyId: o.partyId,
      marketId: o.m.id,
      method: 'BANK_TRANSFER',
      details: { ...BANK, accountNumber: 'SECRET55443322' },
    };
    const proposed = await call(a, 'destinations', proposal);
    expect(proposed.status).toBe(201);
    expect(proposed.body.data.maskedDetails).toBe('••••3322');
    const destinationId = proposed.body.data.id as string;
    expect((await call(a, `destinations/${destinationId}/verify`)).status).toBe(403);
    expect((await call(b, `destinations/${destinationId}/verify`)).status).toBe(200);

    const request = { ...terms(o, 0n), destinationId, amountMinor: '600' };
    const noKey = await world.http().post(`${base}/payouts`).set(a).send(request);
    expect(noKey.status).toBe(400);
    const key = `k-${randomUUID()}`;
    const first = await call(a, 'payouts', request, key);
    expect(first.status).toBe(201);
    const replay = await call(a, 'payouts', request, key);
    expect(replay.body.data.id).toBe(first.body.data.id);
    expect((await statement(o.s.id)).reservedMinor).toBe(600n);

    const payoutPath = `payouts/${first.body.data.id as string}`;
    const next = async (auth: typeof a, action: string, extra: object) => {
      const p = await payout(first.body.data.id as string);
      return call(auth, `${payoutPath}/${action}`, { expectedVersion: p.version, ...extra });
    };
    const hash = { expectedHash: first.body.data.approvalHash as string };
    expect((await next(a, 'approve', hash)).body.error.code).toBe('FOUR_EYES_REQUIRED');
    expect((await next(b, 'approve', hash)).status).toBe(200);
    expect((await next(a, 'mark-sent', { externalReference: 'REF-9' })).status).toBe(200);
    const done = await next(b, 'confirm', { evidenceReference: 'BANK-9' });
    expect(done.body.data).toMatchObject({ status: 'SUCCEEDED', maskedDestination: '••••3322' });

    for (const path of ['payouts', 'destinations', 'collections']) {
      const filter = path === 'collections' ? '' : `?marketId=${o.m.id}`;
      const res = await world.http().get(`${base}/${path}${filter}`).set(a);
      expect(res.status).toBe(200);
      seen.push(res.body);
    }

    const stored = await prisma.$queryRaw<{ text: string }[]>`
      SELECT row_to_json(a)::text AS text FROM audit_logs a
        WHERE a.resource_type IN ('payout_destination', 'settlement_payout')
      UNION ALL SELECT row_to_json(e)::text FROM outbox_messages e
        WHERE e.aggregate_type = 'settlement_payout'
      UNION ALL SELECT response_body::text FROM idempotency_records
        WHERE operation LIKE '%/admin/settlements/%'`;
    expect(stored.length).toBeGreaterThan(0);
    const everything = JSON.stringify(seen) + stored.map((r) => r.text).join('');
    expect(everything).not.toContain('SECRET55443322');
    expect(everything).not.toContain(BANK.accountNumber);
    const row = await prisma.payoutDestination.findUniqueOrThrow({
      where: { id: destinationId },
    });
    expect(row.encryptedDetails).not.toContain('SECRET55443322');

    // A stale sign-in is refused (step-up).
    // A session of its own: the shared one stays usable for later tests.
    const old = await world.staff('FINANCE');
    const me = await world.http().get('/api/v1/me').set(old).expect(200);
    await prisma.userSession.updateMany({
      where: { userId: me.body.data.id as string },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });
    const id = randomUUID();
    const mutations = [
      'payouts',
      ...['approve', 'reject', 'cancel', 'mark-sent', 'confirm']
        .concat('report-failed', 'report-unknown')
        .map((action) => `payouts/${id}/${action}`),
      'destinations',
      ...['verify', 'reject', 'retire'].map((action) => `destinations/${id}/${action}`),
      'collections',
      ...['confirm', 'reject'].map((action) => `collections/${id}/${action}`),
    ];
    expect(mutations).toHaveLength(15);
    for (const path of mutations) {
      const stale = await call(old, path);
      expect([path, stale.status, stale.body.error?.code]).toEqual([
        path,
        403,
        'RECENT_AUTH_REQUIRED',
      ]);
    }
  });
});
