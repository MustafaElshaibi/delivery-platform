import type { INestApplication } from '@nestjs/common';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { Prisma } from '../../src/generated/prisma/client.js';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { contentHash } from '../../src/modules/settlement/domain/hash.js';
import type { Stream } from '../../src/modules/settlement/domain/statement.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

/**
 * T-SETTLEMENT-004 R4 (settlement-lifecycle §4 and §6): statements built from the ledger, claims,
 * the database barriers and the read APIs, against real PostgreSQL. Ledger rows are immutable, so
 * each test builds in its own market.
 */

type Owner = 'PLATFORM' | 'MERCHANT' | 'COURIER';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const receivableOf = (id: string): Account => ['merchant_receivable', 'MERCHANT', id];
const earningsOf = (id: string): Account => ['courier_payable', 'COURIER', id];
const NORMAL: Record<string, 'DEBIT' | 'CREDIT'> = {
  platform_cash: 'DEBIT',
  merchant_receivable: 'DEBIT',
  merchant_payable: 'CREDIT',
  courier_payable: 'CREDIT',
};
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Settlement statements (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let builder: StatementBuilderService;
  let invariant: SettlementInvariantService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    builder = app.get(StatementBuilderService);
    invariant = app.get(SettlementInvariantService);
  });
  afterAll(async () => {
    await app.close();
  });

  const market = (currencyCode: 'YER' | 'USD' = 'YER') =>
    prisma.market.create({
      data: {
        code: `st-${randomUUID().replaceAll('-', '')}`,
        name: 'Settlement integration',
        currencyCode,
        countryCode: 'YE',
        cashRoundingMinor: 100n,
      },
    });

  /** Debits one account and credits another, as one ledger transaction. */
  async function post(
    marketId: string,
    debit: Account,
    credit: Account,
    amountMinor: bigint,
    options: { currency?: string; orderId?: string; tx?: Prisma.TransactionClient } = {},
  ) {
    const currency = options.currency ?? 'YER';
    const run = async (tx: Prisma.TransactionClient) => {
      const ensure = async ([code, ownerType, ownerId]: Account) =>
        ledger.ensureAccount(tx, {
          code,
          ownerType,
          ownerId,
          marketId,
          currency,
          normalSide: NORMAL[code]!,
        });
      const from = await ensure(debit);
      const to = await ensure(credit);
      const { transactionId } = await ledger.post(tx, {
        kind: 'test.settlement',
        sourceType: 'settlement_test',
        sourceId: randomUUID(),
        marketId,
        metadata: options.orderId ? { orderId: options.orderId } : {},
        lines: [
          { accountId: from.id, direction: 'DEBIT', currency, amountMinor },
          { accountId: to.id, direction: 'CREDIT', currency, amountMinor },
        ],
      });
      return transactionId;
    };
    return options.tx ? run(options.tx) : prisma.$transaction(run);
  }

  /** The ledger entry of a transaction on the account of one owner. */
  const entryOf = async (transactionId: string, ownerId: string) =>
    (
      await prisma.ledgerEntry.findFirstOrThrow({
        where: { transactionId, account: { ownerId } },
        select: { id: true },
      })
    ).id;

  /** A manual run up to now (or `cutoffAt`). */
  async function build(marketId: string, stream: Stream = 'MERCHANT', cutoffAt?: Date) {
    await sleep(5);
    const cutoff = cutoffAt ?? new Date();
    return builder.requestManualRun({ marketId, stream, cutoffAt: cutoff, actorId: randomUUID() });
  }

  // period_start can be -infinity, so it is never selected through the client.
  const statementsOf = (partyId: string) =>
    prisma.settlementStatement.findMany({
      where: { partyId },
      orderBy: { id: 'asc' },
      omit: { periodStart: true },
    });
  const periodStartOf = async (id: string) =>
    (
      await prisma.$queryRaw<{ start: string }[]>`
        SELECT period_start::text AS start FROM settlement_statements WHERE id = ${id}::uuid`
    )[0]!.start;
  const linesOf = (statementId: string) =>
    prisma.settlementStatementLine.findMany({
      where: { statementId },
      orderBy: { lineNo: 'asc' },
    });
  const claimsOf = (statementId: string) =>
    prisma.settlementEntryClaim.findMany({ where: { statementId } });

  /** The approval edges (slice R5 builds the service); the database checks them. */
  async function approve(statementId: string) {
    const [submitter, approver] = [randomUUID(), randomUUID()];
    await prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'PENDING_APPROVAL',
        submitted_by = ${submitter}::uuid, submitted_at = now(), version = version + 1
      WHERE id = ${statementId}::uuid`;
    await prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'APPROVED', approved_by = ${approver}::uuid,
        approved_at = now(), approved_hash = content_hash, version = version + 1
      WHERE id = ${statementId}::uuid`;
  }

  async function voidStatement(statementId: string) {
    const s = await prisma.settlementStatement.findUniqueOrThrow({
      where: { id: statementId },
      select: { version: true, contentHash: true },
    });
    await builder.voidStatement({
      statementId,
      actorId: randomUUID(),
      reason: 'built by mistake',
      expectedVersion: s.version,
      expectedHash: s.contentHash,
    });
  }

  async function expectConsistent(marketId: string, stream: Stream = 'MERCHANT') {
    const report = await invariant.check(marketId, stream);
    expect(report.mismatches).toEqual([]);
    expect(report.statementIds).toEqual([]);
    return report;
  }

  async function asOwner<T>(fn: (client: pg.Client) => Promise<T>): Promise<T> {
    const url = new URL(process.env.MIGRATION_DATABASE_URL!);
    url.search = '';
    const client = new pg.Client({ connectionString: url.toString() });
    await client.connect();
    try {
      return await fn(client);
    } finally {
      await client.end();
    }
  }

  it('a manual run builds statements whose lines and totals equal the claimed entries', async () => {
    const m = await market();
    const elsewhere = await market();
    const merchantId = randomUUID();
    const other = randomUUID();
    const courierId = randomUUID();
    const orderId = randomUUID();
    const big = 9_007_199_254_740n;
    const sale = await post(m.id, CASH, payableOf(merchantId), big, { orderId });
    const commission = await post(m.id, receivableOf(merchantId), CASH, 36_793n);
    await post(m.id, CASH, payableOf(other), 500n);
    await post(m.id, CASH, earningsOf(courierId), 60_000n);
    // Not this statement's: another market, and an entry after the cutoff.
    await post(elsewhere.id, CASH, payableOf(merchantId), 7n);
    await sleep(5);
    const cutoff = new Date();
    await sleep(5);
    await post(m.id, CASH, payableOf(merchantId), 999n);

    const result = await build(m.id, 'MERCHANT', cutoff);
    expect(result).toMatchObject({ status: 'DONE', statementCount: 2, skippedPartyIds: [] });

    const [statement, ...more] = await statementsOf(merchantId);
    expect(more).toEqual([]);
    expect(statement).toMatchObject({
      status: 'DRAFT',
      stream: 'MERCHANT',
      partyType: 'MERCHANT',
      marketId: m.id,
      currency: 'YER',
      broughtForwardMinor: 0n,
      periodNetMinor: big - 36_793n,
      netMinor: big - 36_793n,
      payableMinor: big - 36_793n,
      receivableMinor: 0n,
      reservedMinor: 0n,
      paidMinor: 0n,
      collectedMinor: 0n,
      lineCount: 2,
      periodEnd: cutoff,
    });
    expect(await periodStartOf(statement!.id)).toBe('-infinity');

    const lines = await linesOf(statement!.id);
    expect(
      lines.map((l) => [l.lineNo, l.accountCode, l.side, l.amountMinor, l.effectMinor]),
    ).toEqual([
      [1, 'merchant_payable', 'CREDIT', big, big],
      [2, 'merchant_receivable', 'DEBIT', 36_793n, -36_793n],
    ]);
    expect(lines[0]).toMatchObject({ orderId, ledgerTransactionId: sale });
    expect(lines[1]).toMatchObject({ orderId: null, ledgerTransactionId: commission });
    expect(lines.map((l) => l.ledgerEntryId)).toEqual([
      await entryOf(sale, merchantId),
      await entryOf(commission, merchantId),
    ]);
    const claims = await claimsOf(statement!.id);
    expect(claims.map((c) => c.ledgerEntryId).sort()).toEqual(
      lines.map((l) => l.ledgerEntryId).sort(),
    );
    expect(claims.every((c) => c.claimType === 'PERIOD')).toBe(true);
    expect(statement!.contentHash).toBe(
      contentHash(lines.map((l) => ({ ...l, lineType: 'ENTRY' as const }))),
    );
    expect(
      await prisma.outboxMessage.count({
        where: { eventType: 'settlement.statement_ready', aggregateId: statement!.id },
      }),
    ).toBe(1);
    // The merchant run never touches courier earnings.
    expect(await statementsOf(courierId)).toEqual([]);

    const report = await expectConsistent(m.id);
    expect(report.parties.find((p) => p.partyId === merchantId)).toMatchObject({
      ledgerMinor: big - 36_793n + 999n,
      draftPeriodNetMinor: big - 36_793n,
      openOutstandingMinor: 0n,
      unclaimedMinor: 999n,
    });

    const earnings = await build(m.id, 'COURIER_EARNINGS');
    expect(earnings.statementCount).toBe(1);
    expect((await statementsOf(courierId))[0]).toMatchObject({
      partyType: 'COURIER',
      netMinor: 60_000n,
      lineCount: 1,
    });
    await expectConsistent(m.id, 'COURIER_EARNINGS');
  });

  it('refuses a cutoff in the future, an unknown market and a repeated run', async () => {
    const m = await market();
    const future = new Date(Date.now() + 60_000);
    await expect(
      builder.requestManualRun({
        marketId: m.id,
        stream: 'MERCHANT',
        cutoffAt: future,
        actorId: randomUUID(),
      }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_CUTOFF_IN_FUTURE' });
    await expect(build(randomUUID())).rejects.toMatchObject({ code: 'MARKET_NOT_FOUND' });
    const cutoff = new Date();
    const first = await build(m.id, 'MERCHANT', cutoff);
    expect(first).toMatchObject({ status: 'DONE', statementCount: 0 });
    await expect(build(m.id, 'MERCHANT', cutoff)).rejects.toMatchObject({
      code: 'SETTLEMENT_RUN_EXISTS',
    });
    // Building a finished run again changes nothing.
    expect(await builder.buildRun(first.runId)).toEqual(first);
  });

  it('skips a party with an open draft and records it on the run', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await build(m.id);
    await post(m.id, CASH, payableOf(merchantId), 200n);
    const second = await build(m.id);
    expect(second).toMatchObject({ statementCount: 0, skippedPartyIds: [merchantId] });
    expect(await statementsOf(merchantId)).toHaveLength(1);
    await expectConsistent(m.id);
  });

  it('R4-T1: live periods of one party never overlap, whatever writes them', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await build(m.id);
    const [first] = await statementsOf(merchantId);
    // Approved, so the open-draft index is out of the way and only the period constraint is left.
    await approve(first!.id);

    const insert = async (start: Date | null, end: Date) => {
      const run = await prisma.settlementRun.create({
        data: {
          marketId: m.id,
          stream: 'MERCHANT',
          cutoffAt: end,
          trigger: 'MANUAL',
          requestedBy: randomUUID(),
        },
      });
      return prisma.settlementStatement.createMany({
        data: [
          {
            runId: run.id,
            stream: 'MERCHANT',
            partyType: 'MERCHANT',
            partyId: merchantId,
            marketId: m.id,
            currency: 'YER',
            ...(start ? { periodStart: start } : {}),
            periodEnd: end,
            broughtForwardMinor: 0n,
            periodNetMinor: 0n,
            netMinor: 0n,
            payableMinor: 0n,
            receivableMinor: 0n,
            contentHash: createHash('sha256').update('[]').digest('hex'),
            lineCount: 0,
          },
        ],
      });
    };
    const end = first!.periodEnd;
    await expect(insert(null, new Date(end.getTime() + 1000))).rejects.toThrow(
      /settlement_statements_no_overlap/,
    );
    await expect(
      insert(new Date(end.getTime() - 1), new Date(end.getTime() + 2000)),
    ).rejects.toThrow(/settlement_statements_no_overlap/);
    // '(]': the next period starts exactly where the last one ended.
    await expect(insert(end, new Date(end.getTime() + 3000))).resolves.toEqual({ count: 1 });
  });

  it('R4-T2: two concurrent builders make one statement per party and claim nothing twice', async () => {
    const m = await market();
    const parties = Array.from({ length: 6 }, () => randomUUID());
    for (const party of parties) {
      await post(m.id, CASH, payableOf(party), 100n);
      await post(m.id, CASH, payableOf(party), 200n);
    }
    const now = Date.now();
    const results = await Promise.all(
      [now - 1, now].map((cutoff) =>
        builder.requestManualRun({
          marketId: m.id,
          stream: 'MERCHANT',
          cutoffAt: new Date(cutoff),
          actorId: randomUUID(),
        }),
      ),
    );
    expect(results.map((r) => r.status)).toEqual(['DONE', 'DONE']);
    expect(results[0]!.statementCount + results[1]!.statementCount).toBe(parties.length);
    for (const party of parties) {
      const [statement, ...more] = await statementsOf(party);
      expect(more).toEqual([]);
      expect(statement!.netMinor).toBe(300n);
      expect(await claimsOf(statement!.id)).toHaveLength(2);
    }
    await expectConsistent(m.id);

    // The primary key is the barrier: the same entry never gets a second claim.
    const [one] = await statementsOf(parties[0]!);
    const [claim] = await claimsOf(one!.id);
    await expect(
      prisma.settlementEntryClaim.createMany({
        data: [{ ...claim!, claimType: 'PERIOD' }],
      }),
    ).rejects.toThrow();
    // And one run is built by one builder only.
    const run = await prisma.settlementRun.create({
      data: {
        marketId: m.id,
        stream: 'MERCHANT',
        cutoffAt: new Date(now - 2),
        trigger: 'MANUAL',
        requestedBy: randomUUID(),
      },
    });
    const both = await Promise.all([builder.buildRun(run.id), builder.buildRun(run.id)]);
    expect(both.some((r) => r.status === 'DONE')).toBe(true);
  });

  it('R4-T3: an entry that commits after the build is claimed by the next statement', async () => {
    const m = await market();
    const courierId = randomUUID();
    await post(m.id, CASH, earningsOf(courierId), 100n);

    let release = () => {};
    const gate = new Promise<void>((resolve) => (release = resolve));
    let posted = () => {};
    const written = new Promise<void>((resolve) => (posted = resolve));
    let lateTransaction = '';
    const held = prisma.$transaction(
      async (tx) => {
        lateTransaction = await post(m.id, CASH, earningsOf(courierId), 40n, { tx });
        posted();
        await gate;
      },
      { timeout: 30_000 },
    );
    await written;
    // The held transaction started before this cutoff but is not visible to the builder.
    await build(m.id, 'COURIER_EARNINGS');
    const [first] = await statementsOf(courierId);
    expect(first).toMatchObject({ netMinor: 100n, lineCount: 1 });
    release();
    await held;

    const before = await expectConsistent(m.id, 'COURIER_EARNINGS');
    expect(before.parties[0]).toMatchObject({ draftPeriodNetMinor: 100n, unclaimedMinor: 40n });

    await approve(first!.id);
    await build(m.id, 'COURIER_EARNINGS');
    const [, second] = await statementsOf(courierId);
    // The approved first statement is unpaid, so its 100 is brought forward beside the late 40.
    expect(second).toMatchObject({
      broughtForwardMinor: 100n,
      periodNetMinor: 40n,
      netMinor: 140n,
      lineCount: 2,
    });
    const [brought, late] = await linesOf(second!.id);
    expect(brought).toMatchObject({
      lineType: 'BROUGHT_FORWARD',
      effectMinor: 100n,
      carriedFromStatementId: first!.id,
    });
    expect(late!.ledgerTransactionId).toBe(lateTransaction);
    // It happened before this period began.
    expect(late!.occurredAt!.getTime()).toBeLessThanOrEqual(first!.periodEnd.getTime());
    expect(await periodStartOf(second!.id)).not.toBe('-infinity');
    const after = await expectConsistent(m.id, 'COURIER_EARNINGS');
    expect(after.parties[0]).toMatchObject({
      ledgerMinor: 140n,
      openOutstandingMinor: 100n,
      draftPeriodNetMinor: 40n,
      unclaimedMinor: 0n,
    });
  });

  it('a void releases the claims; the snapshot stays and the next build takes the entries', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await build(m.id);
    const [draft] = await statementsOf(merchantId);
    const wanted = {
      statementId: draft!.id,
      actorId: randomUUID(),
      reason: 'wrong cutoff',
      expectedVersion: draft!.version,
      expectedHash: draft!.contentHash,
    };
    await expect(builder.voidStatement({ ...wanted, reason: ' ' })).rejects.toMatchObject({
      code: 'SETTLEMENT_REASON_REQUIRED',
    });
    await expect(builder.voidStatement({ ...wanted, expectedVersion: 9 })).rejects.toMatchObject({
      code: 'SETTLEMENT_VERSION_CONFLICT',
    });
    await expect(
      builder.voidStatement({ ...wanted, expectedHash: 'a'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_HASH_MISMATCH' });
    await expect(
      builder.voidStatement({ ...wanted, statementId: randomUUID() }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_STATEMENT_NOT_FOUND' });

    await builder.voidStatement(wanted);
    expect((await statementsOf(merchantId))[0]).toMatchObject({
      status: 'VOIDED',
      voidReason: 'wrong cutoff',
      version: 2,
    });
    expect(await claimsOf(draft!.id)).toEqual([]);
    expect(await linesOf(draft!.id)).toHaveLength(1);
    await expect(builder.voidStatement(wanted)).rejects.toMatchObject({
      code: 'SETTLEMENT_NOT_DRAFT',
    });
    expect((await expectConsistent(m.id)).parties[0]).toMatchObject({ unclaimedMinor: 100n });

    await build(m.id);
    const [, rebuilt] = await statementsOf(merchantId);
    expect(rebuilt).toMatchObject({ status: 'DRAFT', netMinor: 100n });
    expect(await periodStartOf(rebuilt!.id)).toBe('-infinity');
    await approve(rebuilt!.id);
    await expect(voidStatement(rebuilt!.id)).rejects.toMatchObject({
      code: 'SETTLEMENT_NOT_DRAFT',
    });
    await expectConsistent(m.id);
  });

  it('a carry is checked against its source, and a void releases it', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 300n);
    await build(m.id);
    const [source] = await statementsOf(merchantId);

    /** What slice R5's builder writes for a statement that only brings a remainder forward. */
    const carry = async (amount: bigint) => {
      const [{ start }] = (await prisma.$queryRaw<{ start: Date }[]>`
        SELECT max(period_end) AS start FROM settlement_statements
        WHERE party_id = ${merchantId}::uuid AND status <> 'VOIDED'`) as [{ start: Date }];
      await sleep(5);
      const cutoff = new Date();
      const run = await prisma.settlementRun.create({
        data: {
          marketId: m.id,
          stream: 'MERCHANT',
          cutoffAt: cutoff,
          trigger: 'MANUAL',
          requestedBy: randomUUID(),
        },
      });
      return prisma.$transaction(async (tx) => {
        const { id } = await tx.settlementStatement.create({
          data: {
            runId: run.id,
            stream: 'MERCHANT',
            partyType: 'MERCHANT',
            partyId: merchantId,
            marketId: m.id,
            currency: 'YER',
            periodStart: start,
            periodEnd: cutoff,
            broughtForwardMinor: amount,
            periodNetMinor: 0n,
            netMinor: amount,
            payableMinor: amount,
            receivableMinor: 0n,
            contentHash: 'b'.repeat(64),
            lineCount: 1,
          },
          select: { id: true },
        });
        await tx.settlementCarry.create({
          data: { fromStatementId: source!.id, toStatementId: id, amountMinor: amount },
        });
        await tx.settlementStatementLine.create({
          data: {
            statementId: id,
            lineNo: 1,
            lineType: 'BROUGHT_FORWARD',
            accountCode: 'merchant_payable',
            side: 'CREDIT',
            amountMinor: amount,
            effectMinor: amount,
            carriedFromStatementId: source!.id,
          },
        });
        return id;
      });
    };

    // A draft source is not carried (the party already has an open draft), and a carry is the
    // whole remainder.
    await expect(carry(300n)).rejects.toThrow(/one_open_draft/);
    await approve(source!.id);
    await expect(carry(299n)).rejects.toThrow(/whole remainder/);

    const draft = await carry(300n);
    const markCarried = (to: string) => prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'CARRIED_FORWARD',
        carried_to_statement_id = ${to}::uuid, version = version + 1
      WHERE id = ${source!.id}::uuid`;
    // Not before the carrier is approved.
    await expect(markCarried(draft)).rejects.toThrow(/approved statement holding its carry/);
    await expect(
      prisma.settlementCarry.delete({ where: { fromStatementId: source!.id } }),
    ).rejects.toThrow(/only a voided statement releases its carries/);
    // The draft carrier is not counted: the source is still open.
    expect((await expectConsistent(m.id)).parties[0]).toMatchObject({
      ledgerMinor: 300n,
      openOutstandingMinor: 300n,
      draftPeriodNetMinor: 0n,
    });

    await voidStatement(draft);
    expect(await prisma.settlementCarry.count({ where: { toStatementId: draft } })).toBe(0);
    expect(await linesOf(draft)).toHaveLength(1);

    const second = await carry(300n);
    await approve(second);
    await markCarried(second);
    // Carried once: the source is no longer a remainder.
    await expect(carry(300n)).rejects.toThrow(/only an approved remainder/);
    expect((await expectConsistent(m.id)).parties[0]).toMatchObject({
      ledgerMinor: 300n,
      openOutstandingMinor: 300n,
    });
  });

  it('R4-T4: a claim across markets, currencies, parties or streams is refused', async () => {
    const m = await market();
    const elsewhere = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    const otherMarket = await post(elsewhere.id, CASH, payableOf(merchantId), 5n);
    // The ledger keeps one currency per market, so another currency is another market's entry.
    const dollars = await market('USD');
    const otherCurrency = await post(dollars.id, CASH, payableOf(merchantId), 6n, {
      currency: 'USD',
    });
    const otherParty = randomUUID();
    const foreign = await post(m.id, CASH, payableOf(otherParty), 7n);
    const earnings = await post(m.id, CASH, earningsOf(merchantId), 8n);
    await build(m.id);
    const [statement] = await statementsOf(merchantId);
    // The builder stays inside its market.
    expect(statement).toMatchObject({ netMinor: 100n, lineCount: 1 });

    const claim = (ledgerEntryId: string) =>
      prisma.settlementEntryClaim.create({
        data: { ledgerEntryId, statementId: statement!.id, claimType: 'PERIOD' },
      });
    await expect(claim(await entryOf(otherMarket, merchantId))).rejects.toThrow(/another market/);
    await expect(claim(await entryOf(otherCurrency, merchantId))).rejects.toThrow(
      /another currency/,
    );
    await expect(claim(await entryOf(earnings, merchantId))).rejects.toThrow(/another party/);
    const cashEntry = await prisma.ledgerEntry.findFirstOrThrow({
      where: { transactionId: foreign, account: { code: 'platform_cash' } },
    });
    await expect(claim(cashEntry.id)).rejects.toThrow(/another party/);
    // Right party, market and currency, but added after the statement was built.
    const lateTransaction = await post(m.id, CASH, payableOf(merchantId), 9n);
    await expect(claim(await entryOf(lateTransaction, merchantId))).rejects.toThrow(
      /while the statement is built/,
    );
    await expect(
      prisma.settlementEntryClaim.create({
        data: {
          ledgerEntryId: await entryOf(lateTransaction, merchantId),
          statementId: statement!.id,
          claimType: 'OWN_POSTING',
        },
      }),
    ).rejects.toThrow(/not a posting of this statement/);
  });

  it('R4-T5: lines, claims and snapshots cannot be changed by any role', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await build(m.id);
    const [statement] = await statementsOf(merchantId);
    const [line] = await linesOf(statement!.id);

    const attempts: [string, RegExp, RegExp][] = [
      // [sql, message for the owner, message for the runtime role]
      [
        `UPDATE settlement_statement_lines SET amount_minor = 1, effect_minor = 1 WHERE id = '${line!.id}'`,
        /immutable/,
        /permission denied/,
      ],
      [
        `DELETE FROM settlement_statement_lines WHERE id = '${line!.id}'`,
        /immutable/,
        /permission denied/,
      ],
      [`TRUNCATE settlement_statement_lines`, /never truncated/, /permission denied/],
      [
        `UPDATE settlement_entry_claims SET claim_type = 'OWN_POSTING' WHERE statement_id = '${statement!.id}'`,
        /never changed/,
        /permission denied/,
      ],
      [
        `DELETE FROM settlement_entry_claims WHERE statement_id = '${statement!.id}'`,
        /only a voided statement/,
        /only a voided statement/,
      ],
      [`TRUNCATE settlement_entry_claims`, /never truncated/, /permission denied/],
      [`TRUNCATE settlement_carries`, /never truncated/, /permission denied/],
      [`TRUNCATE settlement_statements CASCADE`, /never truncated/, /permission denied/],
      [
        `DELETE FROM settlement_statements WHERE id = '${statement!.id}'`,
        /never deleted/,
        /permission denied/,
      ],
      [`TRUNCATE settlement_runs CASCADE`, /never truncated/, /permission denied/],
    ];
    await asOwner(async (owner) => {
      for (const [sql, message] of attempts) {
        await expect(owner.query(sql)).rejects.toThrow(message);
      }
    });
    for (const [sql, , message] of attempts) {
      await expect(prisma.$executeRawUnsafe(sql)).rejects.toThrow(message);
    }

    const update = (set: string) =>
      prisma.$executeRawUnsafe(
        `UPDATE settlement_statements SET ${set} WHERE id = '${statement!.id}'`,
      );
    await expect(update(`period_net_minor = 5, net_minor = 5, payable_minor = 5`)).rejects.toThrow(
      /immutable/,
    );
    await expect(update(`content_hash = '${'c'.repeat(64)}'`)).rejects.toThrow(/immutable/);
    await expect(update(`paid_minor = 1`)).rejects.toThrow(/counters are maintained/);
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRaw`SELECT set_config('settlement.counter_update', 'on', true)`;
        await tx.$executeRawUnsafe(
          `UPDATE settlement_statements SET paid_minor = 1 WHERE id = '${statement!.id}'`,
        );
      }),
    ).rejects.toThrow(/counters are maintained/);
    await expect(update(`status = 'PAID'`)).rejects.toThrow(/not allowed/);
    await expect(
      prisma.settlementStatementLine.create({
        data: {
          statementId: statement!.id,
          lineNo: 2,
          lineType: 'ENTRY',
          ledgerEntryId: line!.ledgerEntryId,
          ledgerTransactionId: line!.ledgerTransactionId,
          occurredAt: line!.occurredAt,
          kind: line!.kind,
          sourceType: line!.sourceType,
          sourceId: line!.sourceId,
          accountCode: line!.accountCode,
          side: line!.side,
          amountMinor: line!.amountMinor,
          effectMinor: line!.effectMinor,
        },
      }),
    ).rejects.toThrow(/only when their statement is built/);

    // Four eyes and the approved hash are checked by the database as well.
    const actor = randomUUID();
    await update(
      `status = 'PENDING_APPROVAL', submitted_by = '${actor}', submitted_at = now(), version = 2`,
    );
    const approval = (by: string, hash: string) =>
      update(
        `status = 'APPROVED', approved_by = '${by}', approved_at = now(), approved_hash = ${hash}, version = 3`,
      );
    await expect(approval(actor, 'content_hash')).rejects.toThrow(/four_eyes/);
    await expect(approval(randomUUID(), `'${'d'.repeat(64)}'`)).rejects.toThrow(/approved_hash/);
  });

  it('a statement whose lines do not add up to its totals never commits', async () => {
    const m = await market();
    const cutoff = new Date();
    const run = await prisma.settlementRun.create({
      data: {
        marketId: m.id,
        stream: 'MERCHANT',
        cutoffAt: cutoff,
        trigger: 'MANUAL',
        requestedBy: randomUUID(),
      },
    });
    const data = {
      runId: run.id,
      stream: 'MERCHANT',
      partyType: 'MERCHANT',
      partyId: randomUUID(),
      marketId: m.id,
      currency: 'YER',
      periodEnd: cutoff,
      broughtForwardMinor: 0n,
      periodNetMinor: 100n,
      netMinor: 100n,
      payableMinor: 100n,
      receivableMinor: 0n,
      contentHash: 'e'.repeat(64),
      lineCount: 0,
    };
    await expect(prisma.settlementStatement.createMany({ data: [data] })).rejects.toThrow(
      /do not agree/,
    );
    // Nor in another currency than the market's.
    await expect(
      prisma.settlementStatement.createMany({ data: [{ ...data, currency: 'USD' }] }),
    ).rejects.toThrow(/market's currency/);
    expect(await prisma.settlementStatement.count({ where: { runId: run.id } })).toBe(0);
  });

  describe('read APIs', () => {
    let world: ReturnType<typeof marketplace>;
    let finance: Auth;
    let ops: Auth;
    let geo: { marketId: string; cityId: string };
    let shop: { merchantId: string; owner: Auth };
    let otherShop: { merchantId: string; owner: Auth };
    let courier: { userId: string; auth: Auth };
    let otherCourier: { userId: string; auth: Auth };
    let mine: string;
    let draftOnly: string;
    let earnings: string;

    const get = (path: string, auth: Auth) => world.http().get(`/api/v1${path}`).set(auth);
    const merchantPath = (merchantId: string) => `/merchant/merchants/${merchantId}/settlements`;

    async function staffMember(merchantId: string) {
      const email = `member-${randomUUID()}@example.test`;
      const invite = await world
        .http()
        .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
        .set(ops)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ email, role: 'MANAGER', allBranches: true })
        .expect(201);
      await world
        .http()
        .post('/api/v1/merchant-invitations/accept')
        .send({ token: invite.body.data.token, password: 'S3cure-Passw0rd!', displayName: 'Mgr' })
        .expect(200);
      const login = await world
        .http()
        .post('/api/v1/auth/login')
        .send({ identifier: email, password: 'S3cure-Passw0rd!', clientType: 'MERCHANT_WEB' })
        .expect(200);
      return await secondFactor(app, email, login.body.data);
    }

    beforeAll(async () => {
      world = marketplace(app);
      ops = await world.staff('OPS_ADMIN');
      finance = await world.staff('FINANCE');
      geo = await world.geography(ops);
      shop = await world.merchantWithStore(ops, geo);
      otherShop = await world.merchantWithStore(ops, geo);
      courier = await world.courier(ops, geo.cityId);
      otherCourier = await world.courier(ops, geo.cityId);
      await post(geo.marketId, CASH, payableOf(shop.merchantId), 208_207n);
      await post(geo.marketId, CASH, payableOf(otherShop.merchantId), 500n);
      await post(geo.marketId, CASH, earningsOf(courier.userId), 60_000n);
      await build(geo.marketId);
      await build(geo.marketId, 'COURIER_EARNINGS');
      mine = (await statementsOf(shop.merchantId))[0]!.id;
      draftOnly = (await statementsOf(otherShop.merchantId))[0]!.id;
      earnings = (await statementsOf(courier.userId))[0]!.id;
    }, 120_000);

    it('finance lists runs, statements and lines, filtered and paged, with an audited CSV', async () => {
      const runs = await get(`/admin/settlements/runs?marketId=${geo.marketId}`, finance).expect(
        200,
      );
      expect(runs.body.data.items).toHaveLength(2);

      const page = await get(
        `/admin/settlements/statements?marketId=${geo.marketId}&stream=MERCHANT&limit=1`,
        finance,
      ).expect(200);
      expect(page.body.data.items).toHaveLength(1);
      const rest = await get(
        `/admin/settlements/statements?marketId=${geo.marketId}&stream=MERCHANT&limit=1&cursor=${page.body.data.nextCursor}`,
        finance,
      ).expect(200);
      expect(rest.body.data.nextCursor).toBeNull();
      expect([page.body.data.items[0].id, rest.body.data.items[0].id].sort()).toEqual(
        [mine, draftOnly].sort(),
      );

      const one = await get(`/admin/settlements/statements/${mine}`, finance).expect(200);
      expect(one.body.data).toMatchObject({
        partyId: shop.merchantId,
        netMinor: '208207',
        periodStart: null,
        status: 'DRAFT',
        version: 1,
      });
      expect(one.body.data.contentHash).toMatch(/^[0-9a-f]{64}$/);
      const lines = await get(`/admin/settlements/statements/${mine}/lines`, finance).expect(200);
      expect(lines.body.data).toMatchObject({
        nextAfterLine: null,
        lines: [{ lineNo: 1, amountMinor: '208207', side: 'CREDIT', postedBeforePeriod: false }],
      });
      const csv = await get(`/admin/settlements/statements/${mine}/lines.csv`, finance).expect(200);
      expect(csv.headers['content-type']).toContain('text/csv');
      expect(csv.text).toContain('"208207","2082.07"');
      expect(
        await prisma.auditLog.count({
          where: { action: 'settlement.statement_exported', resourceId: mine },
        }),
      ).toBe(1);

      await get(`/admin/settlements/statements/${randomUUID()}`, finance).expect(404);
      await get(`/admin/settlements/statements/${randomUUID()}/lines.csv`, finance).expect(404);
      await get(`/admin/settlements/statements?status=NOPE`, finance).expect(400);
      await get(`/admin/settlements/statements`, ops).expect(403);
      await get(`/admin/settlements/statements`, shop.owner).expect(403);
    });

    it('a merchant owner sees only their own statements, and none that can still change', async () => {
      // Draft: invisible to the party, also by id.
      expect(
        (await get(merchantPath(shop.merchantId), shop.owner).expect(200)).body.data.items,
      ).toEqual([]);
      await get(`${merchantPath(shop.merchantId)}/${mine}`, shop.owner).expect(404);

      await approve(mine);
      const list = await get(merchantPath(shop.merchantId), shop.owner).expect(200);
      expect(list.body.data.items.map((s: { id: string }) => s.id)).toEqual([mine]);
      // Nothing internal: no actors, hash or version.
      expect(list.body.data.items[0]).not.toHaveProperty('submittedBy');
      expect(list.body.data.items[0]).not.toHaveProperty('approvedBy');
      expect(list.body.data.items[0]).not.toHaveProperty('contentHash');
      const detail = await get(`${merchantPath(shop.merchantId)}/${mine}`, shop.owner).expect(200);
      expect(detail.body.data.statement).toMatchObject({ netMinor: '208207', status: 'APPROVED' });
      expect(detail.body.data.lines).toHaveLength(1);

      // Ownership: another merchant's path, and another merchant's statement under my path.
      await get(merchantPath(shop.merchantId), otherShop.owner).expect(404);
      await get(`${merchantPath(shop.merchantId)}/${mine}`, otherShop.owner).expect(404);
      await get(`${merchantPath(otherShop.merchantId)}/${mine}`, otherShop.owner).expect(404);
      await approve(draftOnly);
      await get(`${merchantPath(shop.merchantId)}/${draftOnly}`, shop.owner).expect(404);
      await get(`${merchantPath(shop.merchantId)}/${earnings}`, shop.owner).expect(404);

      // Membership without the capability.
      const manager = await staffMember(shop.merchantId);
      await get(merchantPath(shop.merchantId), manager).expect(403);
      await get(`${merchantPath(shop.merchantId)}/${mine}`, manager).expect(403);
      await get(merchantPath(shop.merchantId), finance).expect(403);
    });

    it('a courier sees only their own earnings statements', async () => {
      await approve(earnings);
      const list = await get('/courier/earnings/statements', courier.auth).expect(200);
      expect(list.body.data.items.map((s: { id: string }) => s.id)).toEqual([earnings]);
      const detail = await get(`/courier/earnings/statements/${earnings}`, courier.auth).expect(
        200,
      );
      expect(detail.body.data.statement.netMinor).toBe('60000');

      expect(
        (await get('/courier/earnings/statements', otherCourier.auth).expect(200)).body.data.items,
      ).toEqual([]);
      await get(`/courier/earnings/statements/${earnings}`, otherCourier.auth).expect(404);
      // Not a merchant statement, even by id.
      await get(`/courier/earnings/statements/${mine}`, courier.auth).expect(404);
      await get('/courier/earnings/statements', shop.owner).expect(403);
    });
  });
});
