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
import { PayoutWaiting } from '../../src/modules/settlement/application/payout-waiting.service.js';
import { SettlementReadService } from '../../src/modules/settlement/application/settlement-read.service.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import type { Stream } from '../../src/modules/settlement/domain/statement.js';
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

type Owner = 'PLATFORM' | 'MERCHANT' | 'COURIER';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const receivableOf = (id: string): Account => ['merchant_receivable', 'MERCHANT', id];
const earningsOf = (id: string): Account => ['courier_payable', 'COURIER', id];
const DEBIT_NORMAL = new Set(['platform_cash', 'merchant_receivable']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = () => ({ userId: randomUUID() });
const loserCode = (results: PromiseSettledResult<unknown>[]) =>
  (results.find((r) => r.status === 'rejected')?.reason as { code?: string } | undefined)?.code;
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

  const DAY = 86_400_000;

  /** A posting dated in the past, so a manual run can close a period that ended days ago. */
  async function postAt(marketId: string, partyId: string, amountMinor: bigint, daysAgo: number) {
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
      const from = await ensure(CASH);
      const to = await ensure(payableOf(partyId));
      await tx.ledgerTransaction.create({
        data: {
          kind: 'test.settlement',
          sourceType: 'settlement_test',
          sourceId: randomUUID(),
          marketId,
          occurredAt: new Date(Date.now() - daysAgo * DAY),
          entries: {
            create: [
              { accountId: from.id, direction: 'DEBIT', currency: 'YER', amountMinor },
              { accountId: to.id, direction: 'CREDIT', currency: 'YER', amountMinor },
            ],
          },
        },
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

  async function consistent(marketId: string, stream: Stream = 'MERCHANT') {
    const report = await invariant.check(marketId, stream);
    expect(report.mismatches).toEqual([]);
    expect(report.statementIds).toEqual([]);
  }

  /** Builds and approves; returns the party's newest statement. */
  async function approvedStatement(
    marketId: string,
    partyId: string,
    stream: Stream = 'MERCHANT',
    cutoffAt?: Date,
  ) {
    await sleep(5);
    await builder.requestManualRun({
      marketId,
      stream,
      cutoffAt: cutoffAt ?? new Date(),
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
    await inTx((tx) => payouts.cancel(tx, { ...holdStep, reason: 'not needed' }, user(), true));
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

  describe('the waiting time before a statement is paid (D-074l)', () => {
    const setWait = (marketId: string, payoutWaitDays?: number) =>
      ordering(world).setPolicy(finance, 'settlement.merchant_schedule', 'MARKET', marketId, {
        frequency: 'WEEKLY',
        weekday: 6,
        cutoffLocalTime: '00:00',
        timeZone: 'Asia/Aden',
        generationDelayMinutes: 60,
        ...(payoutWaitDays === undefined ? {} : { payoutWaitDays }),
      });
    const reads = () => app.get(SettlementReadService);
    const payableFromOf = async (statementId: string) =>
      (await reads().statement(statementId)).payableFrom;
    const waiting = { code: 'PAYOUT_WAITING_PERIOD' };
    const allocate = (o: Owed, statementId: string, amountMinor: bigint): PreparePayoutInput => ({
      ...terms(o, 0n),
      amountMinor: undefined,
      allocations: [{ statementId, amountMinor }],
    });

    it('refuses a proposal before the date, by amount or by statement', async () => {
      const o = await owed(1_000n);
      expect(await payableFromOf(o.s.id)).toBeNull();
      await setWait(o.m.id, 3);
      const from = (await payableFromOf(o.s.id))!;
      // Local midnight in Aden (UTC+3), 3 days after the local date of the period end.
      expect(from.endsWith('T21:00:00.000Z')).toBe(true);
      expect(Date.parse(from) - o.s.periodEnd.getTime()).toBeGreaterThan(2 * DAY);
      expect(Date.parse(from) - o.s.periodEnd.getTime()).toBeLessThanOrEqual(3 * DAY);

      for (const input of [terms(o, 1_000n), terms(o, 1n), allocate(o, o.s.id, 1_000n)]) {
        await expect(prepare(input)).rejects.toMatchObject({
          ...waiting,
          details: [{ field: 'payableFrom', issue: from }],
        });
      }
      await expect(prepare(terms(o, 1_001n))).rejects.toMatchObject({
        code: 'PAYOUT_OVER_ALLOCATED',
      });
      expect((await statement(o.s.id)).reservedMinor).toBe(0n);

      // The same rule without any waiting time: as before.
      await setWait(o.m.id);
      expect(await payableFromOf(o.s.id)).toBeNull();
      await prepare(terms(o, 1_000n));
    });

    it('uses only the statements that may be paid already, oldest first', async () => {
      const m = await market();
      const partyId = randomUUID();
      await setWait(m.id, 3);
      await postAt(m.id, partyId, 600n, 11);
      // A manual run follows the rule by its own period end.
      const old = await approvedStatement(
        m.id,
        partyId,
        'MERCHANT',
        new Date(Date.now() - 10 * DAY),
      );
      const o = { m, partyId, s: old, destinationId: await destination(m.id, partyId) };
      expect(Date.parse((await payableFromOf(old.id))!)).toBeLessThan(Date.now());
      // A live payout keeps the old one from being carried into the new one.
      const hold = await prepare(terms(o, 100n));
      await post(m.id, CASH, payableOf(partyId), 400n);
      const next = await approvedStatement(m.id, partyId);
      const from = (await payableFromOf(next.id))!;

      await expect(prepare(terms(o, 501n))).rejects.toMatchObject({
        ...waiting,
        details: [{ field: 'payableFrom', issue: from }],
      });
      await expect(prepare(allocate(o, next.id, 1n))).rejects.toMatchObject(waiting);
      const id = await prepare(terms(o, 500n));
      const allocations = await prisma.settlementPayoutAllocation.findMany({
        where: { payoutId: id },
      });
      expect(allocations.map((a) => [a.statementId, a.amountMinor])).toEqual([[old.id, 500n]]);
      expect((await app.get(PayoutReadService).payout(hold)).payableFrom).not.toBeNull();
      await consistent(m.id);
    });

    it('a raised time also stops an earlier proposal at approval and sending, never a sent one', async () => {
      const o = await owed(1_000n);
      await setWait(o.m.id);
      const proposed = await prepare(terms(o, 200n));
      const approved = await prepare(terms(o, 300n));
      await approve(approved);
      const gone = await sent(o, 100n);
      await setWait(o.m.id, 3);

      await expect(approve(proposed)).rejects.toMatchObject(waiting);
      await expect(send(approved)).rejects.toMatchObject(waiting);
      expect((await payout(proposed)).status).toBe('PREPARED');
      expect((await payout(approved)).status).toBe('APPROVED');
      const view = await app.get(PayoutReadService).payout(approved);
      expect(view.payableFrom).toBe(await payableFromOf(o.s.id));

      // A retry is a new proposal and waits too.
      await inTx(async (tx) =>
        payouts.cancel(tx, { ...(await step(proposed)), reason: 'waiting' }, user(), true),
      );
      await expect(prepare({ ...terms(o, 200n), retryOfPayoutId: proposed })).rejects.toMatchObject(
        waiting,
      );

      expect((await app.get(PayoutReadService).payout(gone.id)).payableFrom).toBeNull();
      await confirm(gone.id);
      expect((await payout(gone.id)).status).toBe('SUCCEEDED');
      await setWait(o.m.id, 0);
      await send(approved);
      await consistent(o.m.id);
    });

    it('never holds a collection from a store', async () => {
      const m = await market();
      const partyId = randomUUID();
      await setWait(m.id, 60);
      await post(m.id, receivableOf(partyId), CASH, 300n);
      const s = await approvedStatement(m.id, partyId);
      const id = await inTx((tx) =>
        collections.record(
          tx,
          { statementId: s.id, amountMinor: 300n, channel: 'CASH', externalReference: 'RCPT-9' },
          user(),
        ),
      );
      await inTx((tx) => collections.confirm(tx, id, user()));
      expect((await statement(s.id)).status).toBe('PAID');
    });
  });

  it('lets only one of two parallel payouts exhaust a statement', async () => {
    const o = await owed(1_000n);
    const results = await Promise.allSettled([
      prepare(terms(o, 1_000n)),
      prepare(terms(o, 1_000n)),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(loserCode(results)).toBe('PAYOUT_OVER_ALLOCATED');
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

  it('the API never pays one party with another party’s destination or statement', async () => {
    const m = await market();
    const elsewhere = await market();
    // A neighbour in the same market first: a later run carries its statement, not ours.
    const neighbour = randomUUID();
    await post(m.id, CASH, payableOf(neighbour), 100n);
    const theirs = await approvedStatement(m.id, neighbour);
    const theirDestination = await destination(m.id, neighbour);
    const partyId = randomUUID();
    await post(m.id, CASH, payableOf(partyId), 1_000n);
    const s = await approvedStatement(m.id, partyId);
    const o = { m, partyId, s, destinationId: await destination(m.id, partyId) };
    // The same party in another market.
    await post(elsewhere.id, CASH, payableOf(partyId), 100n);
    const otherMarket = await approvedStatement(elsewhere.id, partyId);
    const otherMarketDestination = await destination(elsewhere.id, partyId);

    const propose = (over: object) =>
      world
        .http()
        .post('/api/v1/admin/settlements/payouts')
        .set(finance)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({
          partyType: 'MERCHANT',
          partyId: o.partyId,
          marketId: o.m.id,
          method: 'BANK_TRANSFER',
          destinationId: o.destinationId,
          ...over,
        });
    const refusals: [object, string][] = [
      [{ amountMinor: '100', destinationId: theirDestination }, 'PAYOUT_DESTINATION_NOT_VERIFIED'],
      [
        { amountMinor: '100', destinationId: otherMarketDestination },
        'PAYOUT_DESTINATION_NOT_VERIFIED',
      ],
      [
        { allocations: [{ statementId: theirs.id, amountMinor: '10' }] },
        'PAYOUT_ALLOCATION_MISMATCH',
      ],
      [
        { allocations: [{ statementId: otherMarket.id, amountMinor: '10' }] },
        'PAYOUT_ALLOCATION_MISMATCH',
      ],
    ];
    for (const [over, code] of refusals) {
      const res = await propose(over);
      expect([over, res.status, res.body.error?.code]).toEqual([over, 422, code]);
    }
    expect(
      await prisma.settlementPayout.count({ where: { partyId: { in: [o.partyId, neighbour] } } }),
    ).toBe(0);
    await propose({ amountMinor: '100' }).expect(201);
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
    expect(loserCode(parallel)).toBe('PAYOUT_STATE');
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
      app.get(PayoutWaiting),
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

  /** Runs SQL as the owner with triggers off, to age timestamps the guards freeze. */
  async function asOwner(sql: string, id: string) {
    const owner = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query("SET LOCAL session_replication_role = 'replica'");
      await owner.query(sql, [id]);
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
  }
  const forcePaid = (id: string) =>
    prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'PAID', version = version + 1
      WHERE id = ${id}::uuid`;

  it('refuses PAID while anything is left to pay, to collect or in flight', async () => {
    const refused = /paid only when nothing is left/;
    const o = await owed(1_000n);
    await expect(forcePaid(o.s.id)).rejects.toThrow(refused); // not paid
    await prepare(terms(o, 1_000n)); // fully reserved, PAYOUT_PROCESSING
    await expect(forcePaid(o.s.id)).rejects.toThrow(refused);
    const m = await market();
    const debtor = randomUUID();
    await post(m.id, receivableOf(debtor), CASH, 300n);
    const s = await approvedStatement(m.id, debtor);
    await expect(forcePaid(s.id)).rejects.toThrow(refused); // not collected
  });

  it('refuses a bare RETURNED, and needs a verified destination to approve and send', async () => {
    const o = await owed(1_000n);
    const paid = await pay(o, 100n);
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_payouts SET status = 'RETURNED', version = version + 1
        WHERE id = ${paid}::uuid`,
    ).rejects.toThrow(/settlement_payouts_return_check/);

    const prepared = await prepare(terms(o, 100n));
    const approved = await prepare(terms(o, 100n));
    await approve(approved);
    await inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user()));
    const refused = /approved and sent only to a verified destination/;
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_payouts SET status = 'APPROVED', approved_by = ${randomUUID()}::uuid,
          approved_at = now(), version = version + 1 WHERE id = ${prepared}::uuid`,
    ).rejects.toThrow(refused);
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_payouts SET status = 'PROCESSING', executed_by = ${randomUUID()}::uuid,
          processing_at = now(), external_reference = 'raw', version = version + 1
        WHERE id = ${approved}::uuid`,
    ).rejects.toThrow(refused);
  });

  it('needs the approval permission to cancel an approved payout', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 100n));
    await approve(id);
    const input = { ...(await step(id)), reason: 'changed our mind' };
    await expect(inTx((tx) => payouts.cancel(tx, input, user(), false))).rejects.toMatchObject({
      code: 'PAYOUT_CANCEL_NEEDS_APPROVER',
    });
    await inTx((tx) => payouts.cancel(tx, input, user(), true));
    expect((await payout(id)).status).toBe('CANCELLED');
  });

  it('measures the failure age from when the outcome became unknown', async () => {
    const o = await owed(1_000n);
    const { id } = await sent(o, 100n);
    const unknown = await step(id);
    await inTx((tx) => payouts.reportUnknown(tx, unknown, user()));
    await asOwner(
      "UPDATE settlement_payouts SET processing_at = now() - interval '40 days' WHERE id = $1",
      id,
    );
    await expect(fail(id)).rejects.toMatchObject({ code: 'PAYOUT_OUTCOME_UNKNOWN' });
    await asOwner(
      "UPDATE settlement_payouts SET unknown_since = now() - interval '40 days' WHERE id = $1",
      id,
    );
    await fail(id);
    expect((await payout(id)).status).toBe('FAILED');
  });

  it('refuses a payout that differs from its allocations, and a later allocation', async () => {
    const o = await owed(1_000n);
    const id = randomUUID();
    const allocation = (tx: TransactionClient, payoutId: string) => tx.$executeRaw`
      INSERT INTO settlement_payout_allocations (payout_id, statement_id, amount_minor)
      VALUES (${payoutId}::uuid, ${o.s.id}::uuid, 50)`;
    await expect(
      inTx(async (tx) => {
        await tx.$executeRaw`
          INSERT INTO settlement_payouts (id, party_type, party_id, market_id, currency, stream,
            amount_minor, method, destination_id, destination_version, approval_hash,
            prepared_by, expires_at, idempotency_key)
          VALUES (${id}::uuid, 'MERCHANT', ${o.partyId}::uuid, ${o.m.id}::uuid, 'YER',
            'MERCHANT', 100, 'BANK_TRANSFER', ${o.destinationId}::uuid, 1,
            ${'a'.repeat(64)}, ${randomUUID()}::uuid, now() + interval '1 day',
            ${`payout:${id}`})`;
        await allocation(tx, id);
      }),
    ).rejects.toThrow(/differs from its allocations/);
    const earlier = await prepare(terms(o, 100n));
    const another = await approvedSecond(o);
    await expect(
      inTx(
        async (tx) => tx.$executeRaw`
        INSERT INTO settlement_payout_allocations (payout_id, statement_id, amount_minor)
        VALUES (${earlier}::uuid, ${another}::uuid, 50)`,
      ),
    ).rejects.toThrow(/only when their payout is prepared/);
  });

  /** A later approved statement of the same merchant (the first is held by a live payout). */
  async function approvedSecond(o: Owed): Promise<string> {
    await post(o.m.id, CASH, payableOf(o.partyId), 500n);
    return (await approvedStatement(o.m.id, o.partyId)).id;
  }

  it('claims only the statement\u2019s own payout line, once, and never as a period line', async () => {
    const o = await owed(1_000n);
    const id = await prepare(terms(o, 300n));
    const other = await approvedSecond(o);
    // A hand-made posting under the payout's name: two debits of the amount, and a credit.
    const entries = await inTx(async (tx) => {
      const account = await ledger.ensureAccount(tx, {
        code: 'merchant_payable',
        ownerType: 'MERCHANT',
        ownerId: o.partyId,
        marketId: o.m.id,
        currency: 'YER',
        normalSide: 'CREDIT',
      });
      const line = (direction: 'DEBIT' | 'CREDIT', amountMinor: bigint) => ({
        accountId: account.id,
        direction,
        currency: 'YER',
        amountMinor,
      });
      const posted = await ledger.post(tx, {
        kind: 'payout.settled',
        sourceType: 'settlement_payout',
        sourceId: id,
        marketId: o.m.id,
        lines: [line('DEBIT', 300n), line('DEBIT', 300n), line('CREDIT', 600n)],
      });
      return tx.ledgerEntry.findMany({
        where: { transactionId: posted.transactionId },
        orderBy: { id: 'asc' },
      });
    });
    const [first, second] = entries.filter((e) => e.direction === 'DEBIT');
    const credit = entries.find((e) => e.direction === 'CREDIT')!;
    const claim = (entryId: string, statementId: string, claimType = 'OWN_POSTING') =>
      prisma.settlementEntryClaim.create({
        data: { ledgerEntryId: entryId, statementId, claimType },
      });
    const notTheLine = /not the payout line of this statement/;
    await expect(claim(first!.id, other)).rejects.toThrow(notTheLine);
    await expect(claim(credit.id, o.s.id)).rejects.toThrow(notTheLine);
    await expect(claim(first!.id, o.s.id, 'PERIOD')).rejects.toThrow(/never a period line/);
    await claim(first!.id, o.s.id);
    await expect(claim(second!.id, o.s.id)).rejects.toThrow(notTheLine);
  });

  it('takes a reversed payout posting as a period line of the next statement', async () => {
    const o = await owed(1_000n);
    const id = await pay(o, 1_000n);
    const transactionId = (await payout(id)).ledgerTransactionId!;
    await inTx((tx) => ledger.reverse(tx, { transactionId, reason: 'returned by the bank' }));
    const next = await approvedStatement(o.m.id, o.partyId);
    expect(next).toMatchObject({ periodNetMinor: 1_000n });
    await consistent(o.m.id);
  });

  it('does not carry a statement with an undecided collection', async () => {
    const m = await market();
    const partyId = randomUUID();
    await post(m.id, receivableOf(partyId), CASH, 300n);
    const s = await approvedStatement(m.id, partyId);
    const collectionId = await inTx((tx) =>
      collections.record(
        tx,
        { statementId: s.id, amountMinor: 300n, channel: 'CASH', externalReference: 'RCPT-2' },
        user(),
      ),
    );
    await post(m.id, CASH, payableOf(partyId), 100n);
    const next = await approvedStatement(m.id, partyId);
    expect(next).toMatchObject({ netMinor: 100n });
    expect((await statement(s.id)).status).toBe('APPROVED');
    await expect(
      prisma.$executeRaw`
        INSERT INTO settlement_carries (from_statement_id, to_statement_id, amount_minor)
        VALUES (${s.id}::uuid, ${next.id}::uuid, -300)`,
    ).rejects.toThrow(/undecided collection/);
    await consistent(m.id);
    await inTx((tx) => collections.confirm(tx, collectionId, user()));
    expect((await statement(s.id)).status).toBe('PAID');
    await consistent(m.id);
  });

  it('pays courier earnings in cash end to end', async () => {
    const ops = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops);
    const courier = await world.courier(ops, geo.cityId);
    const marketId = geo.marketId;
    await ordering(world).setPolicy(finance, 'settlement.payouts', 'MARKET', marketId, {
      methods: ['CASH'],
      proposalExpiryHours: 72,
      feeBearer: 'PLATFORM',
    });
    const me = await world.http().get('/api/v1/me').set(courier.auth).expect(200);
    const partyId = me.body.data.id as string;
    await post(marketId, CASH, earningsOf(partyId), 65_000n);
    const s = await approvedStatement(marketId, partyId, 'COURIER_EARNINGS');
    const destinationId = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'COURIER',
          partyId,
          marketId,
          method: 'CASH',
          details: { name: 'Courier', phone: '+967700001234' },
        },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, destinationId, user()));
    const id = await prepare({
      partyType: 'COURIER',
      partyId,
      marketId,
      method: 'CASH',
      destinationId,
      amountMinor: 65_000n,
    });
    await approve(id);
    await send(id);
    await consistent(marketId, 'COURIER_EARNINGS');
    await confirm(id);
    expect((await statement(s.id)).status).toBe('PAID');
    await consistent(marketId, 'COURIER_EARNINGS');

    const [claim] = await prisma.settlementEntryClaim.findMany({
      where: { statementId: s.id, claimType: 'OWN_POSTING' },
    });
    const entry = await prisma.ledgerEntry.findUniqueOrThrow({
      where: { id: claim!.ledgerEntryId },
      include: { account: true },
    });
    expect([entry.account.code, entry.direction, entry.amountMinor]).toEqual([
      'courier_payable',
      'DEBIT',
      65_000n,
    ]);
    const view = await world
      .http()
      .get(`/api/v1/courier/earnings/statements/${s.id}`)
      .set(courier.auth)
      .expect(200);
    expect(view.body.data.payouts).toEqual([
      expect.objectContaining({
        status: 'SUCCEEDED',
        amountMinor: '65000',
        maskedDestination: '••••1234',
      }),
    ]);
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

  it('names parties from their owning modules and filters payouts by statement', async () => {
    const m = await market();
    const merchant = await prisma.merchant.create({
      data: { name: 'Named Merchant', marketId: m.id },
    });
    const courier = await prisma.user.create({
      data: {
        email: `named-courier-${randomUUID()}@example.test`,
        passwordHash: 'x',
        displayName: 'Named Courier',
      },
    });
    const unknownId = randomUUID();
    await post(m.id, CASH, payableOf(merchant.id), 3_000n);
    await post(m.id, CASH, payableOf(unknownId), 2_000n);
    await post(m.id, CASH, earningsOf(courier.id), 1_000n);
    const unknownCourierId = randomUUID();
    await post(m.id, CASH, earningsOf(unknownCourierId), 500n);
    const merchantStatement = await approvedStatement(m.id, merchant.id);
    const courierStatement = await approvedStatement(m.id, courier.id, 'COURIER_EARNINGS');
    const unknownStatement = (await statementsOf(unknownId)).at(-1)!;
    const destinationId = await destination(m.id, merchant.id);
    const courierDestination = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'COURIER',
          partyId: courier.id,
          marketId: m.id,
          method: 'CASH',
          details: { name: 'Courier', phone: '+967700001234' },
        },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, courierDestination, user()));
    const base = '/api/v1/admin/settlements';
    const get = (path: string, auth = finance) => world.http().get(`${base}/${path}`).set(auth);

    // Statements: a merchant, a courier and a party that does not exist.
    const listed = await get(`statements?marketId=${m.id}&limit=50`).expect(200);
    const nameOf = (rows: { partyId: string; partyName: string | null }[], id: string) =>
      rows.find((r) => r.partyId === id)?.partyName;
    expect(nameOf(listed.body.data.items, merchant.id)).toBe('Named Merchant');
    expect(nameOf(listed.body.data.items, courier.id)).toBe('Named Courier');
    expect(nameOf(listed.body.data.items, unknownId)).toBeNull();
    // A courier that does not exist has no name either (the type is trusted, the id is not found).
    expect(nameOf(listed.body.data.items, unknownCourierId)).toBeNull();
    expect(
      listed.body.data.items.some((r: { partyId: string }) => r.partyId === unknownCourierId),
    ).toBe(true);
    const detail = await get(`statements/${merchantStatement.id}`).expect(200);
    expect(detail.body.data.partyName).toBe('Named Merchant');
    const unknownDetail = await get(`statements/${unknownStatement.id}`).expect(200);
    expect(unknownDetail.body.data.partyName).toBeNull();
    // Only the name is added: no contact details of the party.
    expect(JSON.stringify(listed.body)).not.toContain(courier.email);

    // Payouts and destinations carry the name too; two payouts to one statement, one to another.
    const a = await prepare({
      ...terms({ m, partyId: merchant.id, destinationId } as Owed, 1_000n),
    });
    const b = await prepare({ ...terms({ m, partyId: merchant.id, destinationId } as Owed, 500n) });
    const c = await prepare({
      partyType: 'COURIER',
      partyId: courier.id,
      marketId: m.id,
      method: 'CASH',
      destinationId: courierDestination,
      amountMinor: 1_000n,
    });
    await approve(b);
    const payoutsOf = async (query: string) =>
      (await get(`payouts?${query}`).expect(200)).body.data.items as {
        id: string;
        partyName: string | null;
      }[];
    const byMerchant = await payoutsOf(`marketId=${m.id}`);
    expect(byMerchant.map((p) => [p.id, p.partyName]).sort()).toEqual(
      [
        [a, 'Named Merchant'],
        [b, 'Named Merchant'],
        [c, 'Named Courier'],
      ].sort(),
    );
    expect((await get(`payouts/${a}`).expect(200)).body.data.partyName).toBe('Named Merchant');
    const dests = await get(`destinations?marketId=${m.id}`).expect(200);
    expect(
      dests.body.data.items.map((d: { partyName: string | null }) => d.partyName).sort(),
    ).toEqual(['Named Courier', 'Named Merchant']);

    // The statement filter: only payouts allocated to that statement, combinable, validated.
    const ids = (rows: { id: string }[]) => rows.map((p) => p.id).sort();
    expect(ids(await payoutsOf(`statementId=${merchantStatement.id}`))).toEqual([a, b].sort());
    expect(ids(await payoutsOf(`statementId=${courierStatement.id}`))).toEqual([c]);
    expect(await payoutsOf(`statementId=${unknownStatement.id}`)).toEqual([]);
    expect(ids(await payoutsOf(`statementId=${merchantStatement.id}&status=APPROVED`))).toEqual([
      b,
    ]);
    expect(
      ids(await payoutsOf(`statementId=${merchantStatement.id}&marketId=${randomUUID()}`)),
    ).toEqual([]);
    const paged = await get(`payouts?statementId=${merchantStatement.id}&limit=1`).expect(200);
    expect(paged.body.data.items).toHaveLength(1);
    expect(paged.body.data.nextCursor).not.toBeNull();
    const refused = await get('payouts?statementId=not-a-uuid');
    expect(refused.status).toBe(400);

    // Same permission as before: a role without settlements.read is refused.
    const support = await world.staff('SUPPORT');
    expect((await get(`payouts?statementId=${merchantStatement.id}`, support)).status).toBe(403);
    expect((await get(`statements?marketId=${m.id}`, support)).status).toBe(403);
  });

  it('lists a payout allocated across two statements once under each, and pages through them', async () => {
    const o = await owed(500n);
    const hold = await prepare(terms(o, 100n));
    await post(o.m.id, CASH, payableOf(o.partyId), 700n);
    const s2 = await approvedStatement(o.m.id, o.partyId);
    const holdStep = await step(hold);
    await inTx((tx) => payouts.cancel(tx, { ...holdStep, reason: 'not needed' }, user(), true));
    const both = await prepare({
      ...terms(o, 0n),
      amountMinor: undefined,
      allocations: [
        { statementId: o.s.id, amountMinor: 500n },
        { statementId: s2.id, amountMinor: 600n },
      ],
    });
    const only = await prepare({
      ...terms(o, 0n),
      amountMinor: undefined,
      allocations: [{ statementId: s2.id, amountMinor: 100n }],
    });
    const get = (query: string) =>
      world.http().get(`/api/v1/admin/settlements/payouts?${query}`).set(finance).expect(200);
    const idsOf = async (statementId: string) =>
      (await get(`statementId=${statementId}`)).body.data.items.map((p: { id: string }) => p.id);
    // The payout with two allocations appears exactly once under each statement.
    const first = await idsOf(o.s.id);
    const second = await idsOf(s2.id);
    expect(first.filter((id: string) => id === both)).toHaveLength(1);
    expect(second.filter((id: string) => id === both)).toHaveLength(1);
    expect(new Set(first).size).toBe(first.length);
    expect(new Set(second).size).toBe(second.length);

    // Follow nextCursor from a one-item page to the rest, with no repeats and no gaps.
    const expected = [...(await idsOf(s2.id))].sort();
    const seen: string[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 10; page += 1) {
      const res: { body: { data: { items: { id: string }[]; nextCursor: string | null } } } =
        await get(`statementId=${s2.id}&limit=1${cursor ? `&cursor=${cursor}` : ''}`);
      expect(res.body.data.items.length).toBeLessThanOrEqual(1);
      seen.push(...res.body.data.items.map((p) => p.id));
      cursor = res.body.data.nextCursor;
      if (!cursor) break;
    }
    expect(seen.sort()).toEqual(expected);
    expect(seen).toEqual(expect.arrayContaining([both, only]));
    expect(seen).toHaveLength(2);
  });
});
