import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { RunSchedulingService } from '../../src/modules/settlement/application/run-scheduling.service.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import type { Stream } from '../../src/modules/settlement/domain/statement.js';
import { RunBuildHandler } from '../../src/modules/settlement/infrastructure/run-builder.job.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';

/**
 * T-SETTLEMENT-004 R5 (settlement-lifecycle §4.1, §4.4, §4.6): approval with four eyes, the
 * merchant offset, carries, the scheduler and the admin write routes, against real PostgreSQL.
 * Ledger rows are immutable, so each test builds in its own market.
 */

type Owner = 'PLATFORM' | 'MERCHANT' | 'COURIER';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const receivableOf = (id: string): Account => ['merchant_receivable', 'MERCHANT', id];
const earningsOf = (id: string): Account => ['courier_payable', 'COURIER', id];
const DEBIT_NORMAL = new Set(['platform_cash', 'merchant_receivable']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

describe('Settlement approval, carry and schedules (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let builder: StatementBuilderService;
  let approvals: StatementApprovalService;
  let scheduling: RunSchedulingService;
  let invariant: SettlementInvariantService;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    builder = app.get(StatementBuilderService);
    approvals = app.get(StatementApprovalService);
    scheduling = app.get(RunSchedulingService);
    invariant = app.get(SettlementInvariantService);
  });
  afterAll(async () => {
    await app.close();
  });

  const market = (status: 'ACTIVE' | 'INACTIVE' = 'INACTIVE') =>
    prisma.market.create({
      data: {
        code: `sa-${randomUUID().replaceAll('-', '')}`,
        name: 'Settlement approval integration',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
        status,
      },
    });

  /** Debits one account and credits another, as one ledger transaction. */
  async function post(marketId: string, debit: Account, credit: Account, amountMinor: bigint) {
    await prisma.$transaction(async (tx) => {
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

  async function build(marketId: string, stream: Stream = 'MERCHANT') {
    await sleep(5);
    return builder.requestManualRun({
      marketId,
      stream,
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
  }

  // period_start can be -infinity, so it is never selected through the client.
  const statementsOf = (partyId: string) =>
    prisma.settlementStatement.findMany({
      where: { partyId },
      orderBy: { id: 'asc' },
      omit: { periodStart: true },
    });
  const byId = (id: string) =>
    prisma.settlementStatement.findUniqueOrThrow({
      where: { id },
      omit: { periodStart: true },
    });
  const action = async (statementId: string, actorId: string) => {
    const s = await byId(statementId);
    return { statementId, actorId, expectedVersion: s.version, expectedHash: s.contentHash };
  };
  async function approve(statementId: string) {
    await approvals.submit(await action(statementId, randomUUID()));
    await approvals.approve(await action(statementId, randomUUID()));
  }

  /** Balance of one party account: credit − debit. */
  async function balance(marketId: string, partyId: string, code: string): Promise<bigint> {
    const [row] = await prisma.$queryRaw<{ total: bigint }[]>`
      SELECT COALESCE(SUM(CASE WHEN e.direction = 'CREDIT' THEN e.amount_minor
                               ELSE -e.amount_minor END), 0)::bigint AS total
      FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
      WHERE a.market_id = ${marketId}::uuid AND a.owner_id = ${partyId}::uuid AND a.code = ${code}`;
    return row!.total;
  }
  const normalisations = (statementId: string) =>
    prisma.ledgerTransaction.findMany({
      where: { sourceId: statementId, kind: 'settlement.normalised' },
    });
  const carriesInto = (statementId: string) =>
    prisma.settlementCarry.findMany({ where: { toStatementId: statementId } });

  async function expectConsistent(marketId: string, stream: Stream = 'MERCHANT') {
    const report = await invariant.check(marketId, stream);
    expect(report.mismatches).toEqual([]);
    expect(report.statementIds).toEqual([]);
  }

  it('four eyes: the submitter cannot approve or return, in the service or by raw SQL', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 500n);
    await post(m.id, receivableOf(merchantId), CASH, 200n);
    await build(m.id);
    const [draft] = await statementsOf(merchantId);
    const submitter = randomUUID();

    await expect(approvals.approve(await action(draft!.id, randomUUID()))).rejects.toMatchObject({
      code: 'SETTLEMENT_NOT_PENDING_APPROVAL',
    });
    await approvals.submit(await action(draft!.id, submitter));
    await expect(approvals.submit(await action(draft!.id, submitter))).rejects.toMatchObject({
      code: 'SETTLEMENT_NOT_DRAFT',
    });
    await expect(approvals.approve(await action(draft!.id, submitter))).rejects.toMatchObject({
      code: 'FOUR_EYES_REQUIRED',
    });
    await expect(
      approvals.returnToDraft({
        ...(await action(draft!.id, submitter)),
        reason: 'my own draft',
      }),
    ).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_statements SET status = 'APPROVED', approved_by = submitted_by,
          approved_at = now(), approved_hash = content_hash, version = version + 1
        WHERE id = ${draft!.id}::uuid`,
    ).rejects.toThrow(/settlement_statements_four_eyes_check/);
    // Changing the submitter in the same statement to get around it is refused too.
    await expect(
      prisma.$executeRaw`
        UPDATE settlement_statements SET status = 'APPROVED', approved_by = submitted_by,
          submitted_by = ${randomUUID()}::uuid, approved_at = now(), approved_hash = content_hash,
          version = version + 1
        WHERE id = ${draft!.id}::uuid`,
    ).rejects.toThrow(/immutable/);

    // A stale version or another content is refused, and a refusal posts nothing.
    const wanted = await action(draft!.id, randomUUID());
    await expect(approvals.approve({ ...wanted, expectedVersion: 1 })).rejects.toMatchObject({
      code: 'SETTLEMENT_VERSION_CONFLICT',
    });
    await expect(
      approvals.approve({ ...wanted, expectedHash: 'a'.repeat(64) }),
    ).rejects.toMatchObject({ code: 'SETTLEMENT_HASH_MISMATCH' });
    expect(await normalisations(draft!.id)).toEqual([]);
    expect((await byId(draft!.id)).status).toBe('PENDING_APPROVAL');
  });

  it('a returned statement is a draft again and can be resubmitted or voided', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await build(m.id);
    const [draft] = await statementsOf(merchantId);
    await approvals.submit(await action(draft!.id, randomUUID()));
    await approvals.returnToDraft({
      ...(await action(draft!.id, randomUUID())),
      reason: 'commission looks wrong',
    });
    expect(await byId(draft!.id)).toMatchObject({
      status: 'DRAFT',
      submittedBy: null,
      returnedReason: 'commission looks wrong',
      version: 3,
    });
    await approvals.submit(await action(draft!.id, randomUUID()));
    expect((await byId(draft!.id)).returnedReason).toBeNull();
  });

  it.each([
    // payable = Cr − Dr and receivable = Dr − Cr of the statement, then the balances after.
    ['net ≥ 0, r > 0', 15_000n, 10_000n, 5000n, 0n],
    ['net ≥ 0, r < 0', 15_000n, -2000n, 17_000n, 0n],
    ['net < 0, p > 0', 15_000n, 36_793n, 0n, 21_793n],
    ['net < 0, p < 0', -5000n, 1000n, 0n, 6000n],
  ])('normalisation %s leaves the position in one account', async (_n, p, r, payable, owes) => {
    const m = await market();
    const merchantId = randomUUID();
    const move = async (account: Account, amount: bigint, normal: 'DEBIT' | 'CREDIT') => {
      const up = amount > 0n;
      const size = up ? amount : -amount;
      const debited = (normal === 'DEBIT') === up;
      await post(m.id, debited ? account : CASH, debited ? CASH : account, size);
    };
    await move(payableOf(merchantId), p, 'CREDIT');
    await move(receivableOf(merchantId), r, 'DEBIT');
    await build(m.id);
    const [draft] = await statementsOf(merchantId);
    await approve(draft!.id);

    const posted = await normalisations(draft!.id);
    expect(posted).toHaveLength(1);
    expect(posted[0]).toMatchObject({
      sourceType: 'settlement_statement',
      ruleKey: 'settlement.normalised.merchant',
      ruleVersion: 1,
    });
    const approved = await byId(draft!.id);
    expect(approved).toMatchObject({
      status: 'APPROVED',
      normalisationTransactionId: posted[0]!.id,
      approvedHash: draft!.contentHash,
    });
    expect(await balance(m.id, merchantId, 'merchant_payable')).toBe(payable);
    expect(await balance(m.id, merchantId, 'merchant_receivable')).toBe(-owes);
    expect(
      await prisma.settlementEntryClaim.count({
        where: { statementId: draft!.id, claimType: 'OWN_POSTING' },
      }),
    ).toBe(2);
    expect(
      await prisma.outboxMessage.count({
        where: { eventType: 'settlement.statement_approved', aggregateId: draft!.id },
      }),
    ).toBe(1);
    await expectConsistent(m.id);

    // The offset is the statement's own: the next statement only brings the remainder forward.
    await build(m.id);
    const [, next] = await statementsOf(merchantId);
    expect(next).toMatchObject({
      broughtForwardMinor: p - r,
      periodNetMinor: 0n,
      lineCount: 1,
    });
  });

  it('posts no offset for one account, and a statement with nothing to settle is PAID', async () => {
    const m = await market();
    const single = randomUUID();
    const even = randomUUID();
    await post(m.id, CASH, payableOf(single), 100n);
    await post(m.id, CASH, payableOf(even), 70n);
    await post(m.id, receivableOf(even), CASH, 70n);
    await build(m.id);
    const [one] = await statementsOf(single);
    const [zero] = await statementsOf(even);
    await approve(one!.id);
    await approve(zero!.id);
    expect(await normalisations(one!.id)).toEqual([]);
    expect(await byId(one!.id)).toMatchObject({
      status: 'APPROVED',
      normalisationTransactionId: null,
    });
    expect((await byId(zero!.id)).status).toBe('PAID');
    expect(await normalisations(zero!.id)).toHaveLength(1);
    await expectConsistent(m.id);
  });

  it('two approvers at once: one approval, one offset', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 500n);
    await post(m.id, receivableOf(merchantId), CASH, 200n);
    await build(m.id);
    const [draft] = await statementsOf(merchantId);
    await approvals.submit(await action(draft!.id, randomUUID()));
    const wanted = await action(draft!.id, randomUUID());
    const results = await Promise.allSettled([
      approvals.approve(wanted),
      approvals.approve({ ...wanted, actorId: randomUUID() }),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual(['fulfilled', 'rejected']);
    expect(await normalisations(draft!.id)).toHaveLength(1);
    await expectConsistent(m.id);
  });

  it('carries a positive remainder, and only the approval of the carrier completes it', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 83_207n);
    await build(m.id);
    const [source] = await statementsOf(merchantId);
    await approve(source!.id);
    await post(m.id, CASH, payableOf(merchantId), 208_207n);
    await post(m.id, payableOf(merchantId), CASH, 98_210n);
    await build(m.id);
    const [, carrier] = await statementsOf(merchantId);
    expect(carrier).toMatchObject({
      status: 'DRAFT',
      broughtForwardMinor: 83_207n,
      periodNetMinor: 109_997n,
      netMinor: 193_204n,
      lineCount: 3,
    });
    expect(
      await prisma.settlementStatementLine.findFirstOrThrow({
        where: { statementId: carrier!.id, lineNo: 1 },
      }),
    ).toMatchObject({
      lineType: 'BROUGHT_FORWARD',
      accountCode: 'merchant_payable',
      side: 'CREDIT',
      effectMinor: 83_207n,
      carriedFromStatementId: source!.id,
    });

    await approvals.submit(await action(carrier!.id, randomUUID()));
    expect((await byId(source!.id)).status).toBe('APPROVED');
    await expectConsistent(m.id);
    await approvals.approve(await action(carrier!.id, randomUUID()));
    expect(await byId(source!.id)).toMatchObject({
      status: 'CARRIED_FORWARD',
      carriedToStatementId: carrier!.id,
    });
    await expectConsistent(m.id);
  });

  it('carries a negative remainder, netted against later earnings at approval', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, receivableOf(merchantId), CASH, 200n);
    await build(m.id);
    const [source] = await statementsOf(merchantId);
    await approve(source!.id);
    await post(m.id, CASH, payableOf(merchantId), 150n);
    await build(m.id);
    const [, carrier] = await statementsOf(merchantId);
    expect(carrier).toMatchObject({
      broughtForwardMinor: -200n,
      periodNetMinor: 150n,
      netMinor: -50n,
      receivableMinor: 50n,
    });
    expect(
      await prisma.settlementStatementLine.findFirstOrThrow({
        where: { statementId: carrier!.id, lineNo: 1 },
      }),
    ).toMatchObject({ accountCode: 'merchant_receivable', side: 'DEBIT', amountMinor: 200n });
    await approve(carrier!.id);
    expect((await byId(source!.id)).status).toBe('CARRIED_FORWARD');
    expect(await balance(m.id, merchantId, 'merchant_payable')).toBe(0n);
    expect(await balance(m.id, merchantId, 'merchant_receivable')).toBe(-50n);
    await expectConsistent(m.id);

    // Nothing new: the remainder alone makes the next statement.
    await build(m.id);
    const [, , alone] = await statementsOf(merchantId);
    expect(alone).toMatchObject({ broughtForwardMinor: -50n, periodNetMinor: 0n, lineCount: 1 });
    await expectConsistent(m.id);
  });

  it('carries courier earnings in their single account, with no offset', async () => {
    const m = await market();
    const courierId = randomUUID();
    await post(m.id, CASH, earningsOf(courierId), 60_000n);
    await build(m.id, 'COURIER_EARNINGS');
    const [source] = await statementsOf(courierId);
    await approve(source!.id);
    await post(m.id, CASH, earningsOf(courierId), 5000n);
    await build(m.id, 'COURIER_EARNINGS');
    const [, carrier] = await statementsOf(courierId);
    expect(carrier).toMatchObject({ broughtForwardMinor: 60_000n, netMinor: 65_000n });
    await approve(carrier!.id);
    expect((await byId(source!.id)).status).toBe('CARRIED_FORWARD');
    expect(await normalisations(carrier!.id)).toEqual([]);
    await expectConsistent(m.id, 'COURIER_EARNINGS');
  });

  it('voiding a carrying draft restores its source, which is carried again', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 300n);
    await build(m.id);
    const [source] = await statementsOf(merchantId);
    await approve(source!.id);
    await build(m.id);
    const [, draft] = await statementsOf(merchantId);
    expect(await carriesInto(draft!.id)).toHaveLength(1);
    await builder.voidStatement({
      ...(await action(draft!.id, randomUUID())),
      reason: 'wrong cutoff',
    });
    expect(await carriesInto(draft!.id)).toEqual([]);
    expect(await byId(source!.id)).toMatchObject({
      status: 'APPROVED',
      carriedToStatementId: null,
    });
    await expectConsistent(m.id);
    await build(m.id);
    const [, , again] = await statementsOf(merchantId);
    expect(again).toMatchObject({ broughtForwardMinor: 300n, netMinor: 300n });
    expect(await carriesInto(again!.id)).toHaveLength(1);
  });

  // ── Scheduler ─────────────────────────────────────────────────────────────────────────────────

  const schedule = {
    frequency: 'WEEKLY',
    weekday: 6,
    cutoffLocalTime: '00:00',
    timeZone: 'Asia/Aden',
    generationDelayMinutes: 60,
  };
  const revise = (
    marketId: string,
    revision: number,
    value: Record<string, unknown>,
    effectiveFrom?: Date,
    key = 'settlement.merchant_schedule',
  ) =>
    prisma.policyRevision.create({
      data: {
        key,
        scope: 'MARKET',
        subjectId: marketId,
        marketId,
        revision,
        value: value as object,
        reason: 'integration test',
        effectiveFrom,
      },
      select: { id: true },
    });
  const runsOf = (marketId: string) =>
    prisma.settlementRun.findMany({ where: { marketId }, orderBy: { cutoffAt: 'asc' } });

  it('two schedulers create one run per cutoff, built by the event handler', async () => {
    const m = await market('ACTIVE');
    const inactive = await market('INACTIVE');
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    const revision = await revise(m.id, 1, schedule);
    await revise(inactive.id, 1, schedule);

    // Saturday 2035-01-06 00:00 in Aden, one hour after which the run is due.
    const now = new Date('2035-01-05T22:00:00Z');
    const both = await Promise.all([
      scheduling.scheduleDueRuns(now),
      scheduling.scheduleDueRuns(now),
    ]);
    expect(both.flatMap((r) => r.failures)).toEqual([]);
    const [run, ...more] = await runsOf(m.id);
    expect(more).toEqual([]);
    expect(run).toMatchObject({
      stream: 'MERCHANT',
      trigger: 'SCHEDULED',
      status: 'PENDING',
      policyRevisionId: revision.id,
      requestedBy: null,
      cutoffAt: new Date('2035-01-05T21:00:00Z'),
    });
    await scheduling.scheduleDueRuns(new Date('2035-01-06T12:00:00Z'));
    expect(await runsOf(m.id)).toHaveLength(1);
    expect(await runsOf(inactive.id)).toEqual([]);
    const events = await prisma.outboxMessage.findMany({
      where: { eventType: 'settlement.run_requested', aggregateId: run!.id },
    });
    expect(events).toHaveLength(1);

    const handler = new RunBuildHandler(new EventHandlerRegistry(), builder);
    const event = { payload: { runId: run!.id } } as unknown as Parameters<
      typeof handler.handle
    >[0];
    await handler.handle(event);
    await handler.handle(event);
    expect((await runsOf(m.id))[0]).toMatchObject({ status: 'DONE', statementCount: 1 });
    expect(await statementsOf(merchantId)).toHaveLength(1);
  });

  it('a schedule change with effectiveFrom governs only later cutoffs; courier separately', async () => {
    const m = await market('ACTIVE');
    const first = await revise(m.id, 1, schedule);
    const second = await revise(
      m.id,
      2,
      { ...schedule, frequency: 'DAILY' },
      new Date('2035-01-08T12:00:00Z'),
    );
    const courier = await revise(m.id, 1, schedule, undefined, 'settlement.courier_schedule');

    await scheduling.scheduleDueRuns(new Date('2035-01-08T11:00:00Z'));
    await scheduling.scheduleDueRuns(new Date('2035-01-10T00:00:00Z'));
    expect(
      (await runsOf(m.id)).map((r) => [r.stream, r.cutoffAt.toISOString(), r.policyRevisionId]),
    ).toEqual(
      expect.arrayContaining([
        ['MERCHANT', '2035-01-05T21:00:00.000Z', first.id],
        ['MERCHANT', '2035-01-09T21:00:00.000Z', second.id],
        ['COURIER_EARNINGS', '2035-01-05T21:00:00.000Z', courier.id],
      ]),
    );
    expect(await runsOf(m.id)).toHaveLength(3);
  });

  it('the sweep builds a run whose event was lost', async () => {
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await sleep(5);
    const runId = await builder.createRun({
      marketId: m.id,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    expect((await runsOf(m.id))[0]).toMatchObject({ status: 'PENDING' });
    expect(await scheduling.resumeRuns(20, m.id)).toEqual({ resumed: 1, failures: [] });
    expect((await runsOf(m.id))[0]).toMatchObject({ id: runId, status: 'DONE' });
    expect(await statementsOf(merchantId)).toHaveLength(1);
  });

  // ── Routes ────────────────────────────────────────────────────────────────────────────────────

  it('finance sets a schedule through the policy API; the time zone is required', async () => {
    const world = marketplace(app);
    const finance = await world.staff('FINANCE');
    const m = await market();
    const url = `/api/v1/admin/policies/settlement.merchant_schedule/scopes/MARKET?subjectId=${m.id}`;
    // D-037 for Aden: weekly, Saturday 00:00, built an hour later.
    const value = { ...schedule, minimumPayoutMinor: '0' };
    const put = (body: object) => world.http().put(url).set(finance).send(body);

    const missing = { ...value, timeZone: undefined };
    await put({ value: missing, reason: 'no zone', expectedRevision: 0 }).expect(400);
    await put({ value, reason: 'D-037', expectedRevision: 0 }).expect(200);
    await put({
      value: { ...value, frequency: 'DAILY' },
      reason: 'daily from later',
      expectedRevision: 1,
      effectiveFrom: new Date(Date.now() + 3_600_000).toISOString(),
    }).expect(200);
    expect(await prisma.policyRevision.count({ where: { subjectId: m.id } })).toBe(2);
  });

  it('admin routes: run, submit, four eyes on approve, void', async () => {
    const world = marketplace(app);
    const [preparer, approver] = [await world.staff('FINANCE'), await world.staff('FINANCE')];
    const m = await market();
    const merchantId = randomUUID();
    await post(m.id, CASH, payableOf(merchantId), 100n);
    await sleep(5);
    const base = '/api/v1/admin/settlements';

    const request = { marketId: m.id, stream: 'MERCHANT', cutoffAt: new Date().toISOString() };
    const created = await world.http().post(`${base}/runs`).set(preparer).send(request).expect(201);
    expect(created.body.data).toMatchObject({ status: 'PENDING', trigger: 'MANUAL' });
    await world.http().post(`${base}/runs`).set(preparer).send(request).expect(409);
    await world
      .http()
      .post(`${base}/runs`)
      .set(preparer)
      .send({ ...request, cutoffAt: '2035-01-01T00:00:00' })
      .expect(400);
    await builder.buildRun(created.body.data.id as string);

    const [draft] = await statementsOf(merchantId);
    const statement = `${base}/statements/${draft!.id}`;
    const send = async (path: string, auth: typeof preparer, extra: object = {}) => {
      const s = await byId(draft!.id);
      return world
        .http()
        .post(`${statement}/${path}`)
        .set(auth)
        .send({ expectedVersion: s.version, expectedHash: s.contentHash, ...extra });
    };
    await world.http().post(`${statement}/submit`).set(preparer).send({}).expect(400);
    const submitted = await send('submit', preparer);
    expect(submitted.status).toBe(200);
    expect(submitted.body.data.status).toBe('PENDING_APPROVAL');
    const own = await send('approve', preparer);
    expect([own.status, own.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
    expect((await send('return', approver, { reason: 'check it again' })).status).toBe(200);
    expect((await send('submit', preparer)).status).toBe(200);
    expect((await send('void', preparer, { reason: 'not a draft' })).status).toBe(409);
    const approved = await send('approve', approver);
    expect(approved.status).toBe(200);
    expect(approved.body.data).toMatchObject({ status: 'APPROVED', netMinor: '100' });
  });
});
