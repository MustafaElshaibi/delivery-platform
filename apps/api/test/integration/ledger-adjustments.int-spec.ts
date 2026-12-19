import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import { AdjustmentService } from '../../src/modules/ledger/application/adjustment.service.js';
import { AdjustmentExpiryJob } from '../../src/modules/ledger/infrastructure/adjustment-expiry.job.js';
import { approvalHash } from '../../src/modules/ledger/domain/adjustment.js';
import {
  type AccountCode,
  catalogueAccount,
  LedgerService,
  PostingService,
} from '../../src/modules/ledger/ledger.public.js';
import { SettlementInvariantService } from '../../src/modules/settlement/application/settlement-invariant.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-002 R8 (settlement-lifecycle §3.1, §6.1): authorised adjustments and manual
 * reversals against real PostgreSQL. Ledger rows are immutable, so every test uses its own
 * merchant or courier; the markets are shared.
 */

const user = () => ({ userId: randomUUID() });
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const code = (e: unknown) => (e as { code?: string }).code;
const loserCode = (results: PromiseSettledResult<unknown>[]) =>
  code(results.find((r) => r.status === 'rejected')?.reason);

const ALL_ENABLED = [
  'COMMISSION_UNDERCHARGED',
  'COMMISSION_OVERCHARGED',
  'MERCHANT_GOODWILL_CREDIT',
  'COURIER_GOODWILL_CREDIT',
  'COURIER_RECEIVABLE_RECOVERY',
  'REVERSAL',
];
const DEFAULT_ENABLED = ALL_ENABLED.filter((t) => t !== 'COURIER_RECEIVABLE_RECOVERY');

describe('Ledger adjustments (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let posting: PostingService;
  let adjustments: AdjustmentService;
  let expiry: AdjustmentExpiryJob;
  let builder: StatementBuilderService;
  let invariant: SettlementInvariantService;
  let world: ReturnType<typeof marketplace>;
  let finance: Auth;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };

  const setAdjustmentPolicy = (enabledTemplates: string[]) =>
    ordering(world).setPolicy(finance, 'ledger.adjustments', 'PLATFORM', null, {
      proposalExpiryHours: 72,
      enabledTemplates,
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    posting = app.get(PostingService);
    adjustments = app.get(AdjustmentService);
    expiry = new AdjustmentExpiryJob(adjustments, new PinoLogger({}));
    builder = app.get(StatementBuilderService);
    invariant = app.get(SettlementInvariantService);
    world = marketplace(app);
    finance = await world.staff('FINANCE');
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    await setAdjustmentPolicy(ALL_ENABLED);
  });
  afterAll(async () => {
    await ordering(world).setPolicy(finance, 'ledger.adjustments', 'PLATFORM', null, null);
    await app.close();
  });

  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) => prisma.$transaction(work);
  type Geo = { marketId: string; cityId: string };
  const merchant = async (g: Geo = geo) => (await world.merchantWithStore(ops, g)).merchantId;
  const courier = async (g: Geo = geo) => (await world.courier(ops, g.cityId)).userId;
  const enableOffset = (enabled: boolean, marketId = geo.marketId) =>
    ordering(world).setPolicy(finance, 'settlement.courier_receivable_offset', 'MARKET', marketId, {
      enabled,
    });

  type Proposal = Parameters<AdjustmentService['propose']>[1];
  const propose = (input: Proposal, actor = user()) =>
    inTx((tx) => adjustments.propose(tx, input, actor));
  const goodwill = (partyId: string, amountMinor = 2500n): Proposal => ({
    kind: 'MERCHANT_GOODWILL_CREDIT',
    marketId: geo.marketId,
    partyId,
    amountMinor,
    reason: 'Late delivery goodwill',
  });
  const row = (id: string) => prisma.ledgerAdjustment.findUniqueOrThrow({ where: { id } });
  async function approve(id: string, actor = user(), overrides: Record<string, unknown> = {}) {
    const r = await row(id);
    return inTx((tx) =>
      adjustments.approve(
        tx,
        {
          adjustmentId: id,
          expectedVersion: r.version,
          expectedHash: r.approvalHash,
          ...overrides,
        },
        actor,
      ),
    );
  }
  const rejects = (promise: Promise<unknown>, expected: string) =>
    expect(promise.catch((e: unknown) => code(e))).resolves.toBe(expected);

  /** A balanced test posting between two ledger accounts of a party in the shared market. */
  async function post(
    debit: [string, 'PLATFORM' | 'MERCHANT' | 'COURIER', string | null],
    credit: [string, 'PLATFORM' | 'MERCHANT' | 'COURIER', string | null],
    amountMinor: bigint,
    kind = 'test.adjustment',
    sourceType = 'adjustment_test',
    marketId = geo.marketId,
  ) {
    const normal = (c: string) => catalogueAccount(c as AccountCode)!.normalSide;
    return inTx(async (tx) => {
      const ensure = ([c, ownerType, ownerId]: typeof debit) =>
        ledger.ensureAccount(tx, {
          code: c,
          ownerType,
          ownerId,
          marketId,
          currency: 'YER',
          normalSide: normal(c),
        });
      const from = await ensure(debit);
      const to = await ensure(credit);
      return ledger.post(tx, {
        kind,
        sourceType,
        sourceId: randomUUID(),
        marketId,
        lines: [
          { accountId: from.id, direction: 'DEBIT', currency: 'YER', amountMinor },
          { accountId: to.id, direction: 'CREDIT', currency: 'YER', amountMinor },
        ],
      });
    });
  }
  const balance = (c: string, ownerType: 'MERCHANT' | 'COURIER', ownerId: string) =>
    ledger.balanceOf({ code: c, ownerType, ownerId, marketId: geo.marketId, currency: 'YER' });
  const postings = (sourceId: string) => prisma.ledgerTransaction.count({ where: { sourceId } });

  it('posts an approved template once: lines, rule version, row state and event', async () => {
    const merchantId = await merchant();
    const id = await propose(goodwill(merchantId));
    expect((await row(id)).status).toBe('PROPOSED');
    expect(await postings(id)).toBe(0);
    expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(0n);

    await approve(id);
    const done = await row(id);
    expect(done.status).toBe('APPROVED');
    expect(done.ledgerTransactionId).not.toBeNull();
    expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(2500n);
    const tx = await prisma.ledgerTransaction.findUniqueOrThrow({
      where: { id: done.ledgerTransactionId! },
    });
    expect([tx.kind, tx.sourceType, tx.sourceId, tx.ruleKey, tx.ruleVersion]).toEqual([
      'adjustment.merchant_goodwill_credit',
      'ledger_adjustment',
      id,
      'adjustment.merchant_goodwill_credit',
      1,
    ]);
    expect(
      await prisma.outboxMessage.count({
        where: { eventType: 'ledger.adjustment_approved', aggregateId: id },
      }),
    ).toBe(1);
    const audit = await prisma.auditLog.findMany({
      where: { resourceType: 'ledger_adjustment', resourceId: id },
    });
    expect(audit.map((a) => a.action).sort()).toEqual([
      'ledger.adjustment_approved',
      'ledger.adjustment_proposed',
    ]);
    expect(JSON.stringify(audit.map((a) => a.metadata))).not.toContain('goodwill');
  });

  it('commission templates move the merchant payable both ways', async () => {
    const merchantId = await merchant();
    await approve(await propose({ ...goodwill(merchantId, 5000n) }));
    await approve(
      await propose({ ...goodwill(merchantId, 1000n), kind: 'COMMISSION_UNDERCHARGED' }),
    );
    expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(4000n);
    await approve(await propose({ ...goodwill(merchantId, 300n), kind: 'COMMISSION_OVERCHARGED' }));
    expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(4300n);
  });

  it('refuses a disabled or gated template, at proposal and at approval', async () => {
    const merchantId = await merchant();
    // Never enableable: no approved account, or reductions are "later".
    await rejects(
      propose({ ...goodwill(merchantId), kind: 'MERCHANT_RECEIVABLE_WRITE_OFF' }),
      'ADJUSTMENT_TEMPLATE_DISABLED',
    );
    await rejects(
      propose({ ...goodwill(await courier()), kind: 'COURIER_PAY_REDUCTION' }),
      'ADJUSTMENT_TEMPLATE_DISABLED',
    );
    // The policy itself refuses to list them.
    const path = '/api/v1/admin/policies/ledger.adjustments/scopes/PLATFORM';
    for (const gated of ['COURIER_PAY_REDUCTION', 'MERCHANT_RECEIVABLE_WRITE_OFF']) {
      const current = await world.http().get(path).set(finance).expect(200);
      const refused = await world
        .http()
        .put(path)
        .set(finance)
        .send({
          value: { proposalExpiryHours: 72, enabledTemplates: [gated] },
          reason: 'Integration test setting',
          expectedRevision: current.body.data.revision,
        });
      expect([400, 422]).toContain(refused.status);
    }

    // Switched off by policy between proposal and approval.
    const id = await propose(goodwill(merchantId));
    await setAdjustmentPolicy(DEFAULT_ENABLED.filter((t) => t !== 'MERCHANT_GOODWILL_CREDIT'));
    try {
      await rejects(approve(id), 'ADJUSTMENT_TEMPLATE_DISABLED');
      await rejects(propose(goodwill(merchantId)), 'ADJUSTMENT_TEMPLATE_DISABLED');
    } finally {
      await setAdjustmentPolicy(ALL_ENABLED);
    }
    expect((await row(id)).status).toBe('PROPOSED');
    expect(await postings(id)).toBe(0);
  });

  it('refuses the proposer as approver or rejector, in the service and in the database', async () => {
    const merchantId = await merchant();
    const proposer = user();
    const id = await propose(goodwill(merchantId), proposer);
    await rejects(approve(id, proposer), 'FOUR_EYES_REQUIRED');
    const r = await row(id);
    await rejects(
      inTx((tx) =>
        adjustments.reject(
          tx,
          { adjustmentId: id, expectedVersion: r.version, reason: 'Not owed' },
          proposer,
        ),
      ),
      'FOUR_EYES_REQUIRED',
    );
    expect(await postings(id)).toBe(0);

    // Even a statement that skips the service cannot approve one's own proposal (CHECK).
    const spare = await post(
      ['platform_cash', 'PLATFORM', null],
      ['merchant_payable', 'MERCHANT', merchantId],
      1n,
    );
    await expect(
      prisma.$executeRaw`UPDATE ledger_adjustments SET status = 'APPROVED', approved_by = proposed_by,
        decided_at = now(), ledger_transaction_id = ${spare.transactionId}::uuid WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/four_eyes_check/);
    await expect(
      prisma.$executeRaw`UPDATE ledger_adjustments SET status = 'REJECTED', rejected_by = proposed_by,
        reject_reason = 'x', decided_at = now() WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/four_eyes_check/);
    expect((await row(id)).status).toBe('PROPOSED');
  });

  it('binds approval to the version and hash that were read', async () => {
    const merchantId = await merchant();
    const id = await propose(goodwill(merchantId));
    await rejects(
      approve(id, user(), { expectedHash: 'a'.repeat(64) }),
      'ADJUSTMENT_HASH_MISMATCH',
    );
    await rejects(approve(id, user(), { expectedVersion: 9 }), 'ADJUSTMENT_VERSION_CONFLICT');
    expect(await postings(id)).toBe(0);
  });

  it('posts once on a double or concurrent approval', async () => {
    const merchantId = await merchant();
    const id = await propose(goodwill(merchantId));
    const results = await Promise.allSettled([approve(id), approve(id), approve(id)]);
    expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(loserCode(results)).toBe('ADJUSTMENT_STATE');
    expect(await postings(id)).toBe(1);
    expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(2500n);
    await rejects(approve(id), 'ADJUSTMENT_STATE');
    expect(await postings(id)).toBe(1);
    // The ledger key and the row's unique transaction also hold without the service.
    await expect(
      prisma.ledgerAdjustment.update({ where: { id }, data: { status: 'REJECTED' } }),
    ).rejects.toThrow(/final/);
  });

  it('rejects a proposal by another person and posts nothing', async () => {
    const merchantId = await merchant();
    const id = await propose(goodwill(merchantId));
    const r = await row(id);
    await inTx((tx) =>
      adjustments.reject(
        tx,
        { adjustmentId: id, expectedVersion: r.version, reason: 'Not owed' },
        user(),
      ),
    );
    const done = await row(id);
    expect([done.status, done.rejectReason]).toEqual(['REJECTED', 'Not owed']);
    await rejects(approve(id), 'ADJUSTMENT_STATE');
    expect(await postings(id)).toBe(0);
  });

  it('requires a reason and refuses unknown parties, bad amounts and foreign evidence', async () => {
    const merchantId = await merchant();
    await rejects(
      propose({ ...goodwill(merchantId), reason: ' x ' }),
      'ADJUSTMENT_REASON_REQUIRED',
    );
    await rejects(propose(goodwill(randomUUID())), 'ADJUSTMENT_PARTY_NOT_FOUND');
    await rejects(propose(goodwill(await courier())), 'ADJUSTMENT_PARTY_NOT_FOUND');
    await rejects(propose(goodwill(merchantId, 0n)), 'ADJUSTMENT_AMOUNT_INVALID');
    await rejects(
      propose({ ...goodwill(merchantId), evidenceFileId: randomUUID() }),
      'EVIDENCE_NOT_ATTACHABLE',
    );
  });

  describe('manual reversal', () => {
    it('reverses a posting through four eyes, once', async () => {
      const merchantId = await merchant();
      const goodwillId = await propose(goodwill(merchantId, 4000n));
      await approve(goodwillId);
      const original = (await row(goodwillId)).ledgerTransactionId!;
      expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(4000n);

      const id = await propose({
        kind: 'REVERSAL',
        reversesTransactionId: original,
        reason: 'Credited by mistake',
      });
      const proposed = await row(id);
      expect([proposed.template, proposed.partyId, proposed.amountMinor]).toEqual([
        null,
        null,
        4000n,
      ]);
      // Two live proposals for one posting are refused.
      await rejects(
        propose({ kind: 'REVERSAL', reversesTransactionId: original, reason: 'Again' }),
        'ADJUSTMENT_REVERSAL_PENDING',
      );
      const results = await Promise.allSettled([approve(id), approve(id)]);
      expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
      expect(loserCode(results)).toBe('ADJUSTMENT_STATE');
      expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(0n);
      const reversal = await prisma.ledgerTransaction.findUniqueOrThrow({
        where: { id: (await row(id)).ledgerTransactionId! },
      });
      expect([reversal.kind, reversal.reversesId]).toEqual(['ledger.reversal', original]);
    });

    it('refuses a reversal of a reversal and of an already reversed posting', async () => {
      const merchantId = await merchant();
      const goodwillId = await propose(goodwill(merchantId));
      await approve(goodwillId);
      const original = (await row(goodwillId)).ledgerTransactionId!;
      const id = await propose({
        kind: 'REVERSAL',
        reversesTransactionId: original,
        reason: 'Wrong',
      });
      await approve(id);
      const reversal = (await row(id)).ledgerTransactionId!;

      await rejects(
        propose({ kind: 'REVERSAL', reversesTransactionId: reversal, reason: 'Undo the undo' }),
        'ADJUSTMENT_REVERSAL_OF_REVERSAL',
      );
      await rejects(
        propose({ kind: 'REVERSAL', reversesTransactionId: original, reason: 'Twice' }),
        'ADJUSTMENT_ALREADY_REVERSED',
      );
      // The ledger itself refuses too, whatever the service says.
      await expect(
        inTx((tx) => ledger.reverse(tx, { transactionId: reversal, reason: 'Undo the undo' })),
      ).rejects.toMatchObject({ code: 'LEDGER_REVERSAL_NOT_REVERSIBLE' });
    });

    it('refuses settlement-owned and payout postings', async () => {
      const merchantId = await merchant();
      const normalised = await inTx((tx) =>
        posting.record(tx, {
          rule: 'settlement.normalised.merchant',
          sourceId: randomUUID(),
          marketId: geo.marketId,
          currency: 'YER',
          input: { merchantId, offsetMinor: 100n },
        }),
      );
      await rejects(
        propose({
          kind: 'REVERSAL',
          reversesTransactionId: normalised!.transactionId,
          reason: 'Offset was wrong',
        }),
        'ADJUSTMENT_SETTLEMENT_OWNED',
      );
      // A posting recorded before the registry has no rule key: its kind decides.
      const payout = await post(
        ['merchant_payable', 'MERCHANT', merchantId],
        ['platform_cash', 'PLATFORM', null],
        100n,
        'payout.settled',
        'settlement_payout',
      );
      await rejects(
        propose({
          kind: 'REVERSAL',
          reversesTransactionId: payout.transactionId,
          reason: 'Payout was wrong',
        }),
        'ADJUSTMENT_SETTLEMENT_OWNED',
      );
      await rejects(
        propose({ kind: 'REVERSAL', reversesTransactionId: randomUUID(), reason: 'No such' }),
        'LEDGER_TRANSACTION_NOT_FOUND',
      );
    });

    it('reverses an ordinary business posting', async () => {
      const merchantId = await merchant();
      const original = await post(
        ['platform_cash', 'PLATFORM', null],
        ['merchant_payable', 'MERCHANT', merchantId],
        7000n,
      );
      const id = await propose({
        kind: 'REVERSAL',
        reversesTransactionId: original.transactionId,
        reason: 'Posted to the wrong merchant',
      });
      await approve(id);
      expect(await balance('merchant_payable', 'MERCHANT', merchantId)).toBe(0n);
    });
  });

  describe('courier receivable recovery (D-038)', () => {
    const recovery = (partyId: string, amountMinor: bigint): Proposal => ({
      kind: 'COURIER_RECEIVABLE_RECOVERY',
      marketId: geo.marketId,
      partyId,
      amountMinor,
      reason: 'Agreed deduction for the reviewed shortage',
    });
    /** A reviewed debt (N5): Dr courier_receivable, Cr the remittance suspense. */
    const debt = (courierId: string, amountMinor: bigint) =>
      post(
        ['courier_receivable', 'COURIER', courierId],
        ['cash_remittance_suspense', 'PLATFORM', null],
        amountMinor,
        'cash.discrepancy_resolved',
        'test_discrepancy',
      );
    const owed = (courierId: string) => balance('courier_receivable', 'COURIER', courierId);

    it('is refused while the market policy is off (the default)', async () => {
      await enableOffset(false);
      const courierId = await courier();
      await debt(courierId, 10_000n);
      await rejects(propose(recovery(courierId, 5000n)), 'ADJUSTMENT_COURIER_OFFSET_DISABLED');
    });

    it('is capped by the reviewed receivable, open proposals and the books at approval', async () => {
      await enableOffset(true);
      try {
        const courierId = await courier();
        await rejects(propose(recovery(courierId, 100n)), 'ADJUSTMENT_ABOVE_RECEIVABLE');
        await debt(courierId, 10_000n);
        await rejects(propose(recovery(courierId, 10_001n)), 'ADJUSTMENT_ABOVE_RECEIVABLE');

        const a = await propose(recovery(courierId, 6000n));
        // 6000 is already proposed: only 4000 is left to propose.
        await rejects(propose(recovery(courierId, 4001n)), 'ADJUSTMENT_ABOVE_RECEIVABLE');
        const b = await propose(recovery(courierId, 4000n));

        // The debt shrinks by other means before approval: the cap is checked against the books.
        await post(
          ['platform_cash', 'PLATFORM', null],
          ['courier_receivable', 'COURIER', courierId],
          5000n,
        );
        expect(await owed(courierId)).toBe(5000n);
        await rejects(approve(a), 'ADJUSTMENT_ABOVE_RECEIVABLE');
        await approve(b);
        expect(await owed(courierId)).toBe(1000n);
        expect(await balance('courier_payable', 'COURIER', courierId)).toBe(-4000n);
      } finally {
        await enableOffset(false);
      }
    });

    it('lets two concurrent approvals recover exactly what is owed, no more', async () => {
      await enableOffset(true);
      try {
        const courierId = await courier();
        await debt(courierId, 6000n);
        const a = await propose(recovery(courierId, 4000n));
        const b = await propose(recovery(courierId, 2000n));
        const results = await Promise.allSettled([approve(a), approve(b)]);
        expect(results.every((r) => r.status === 'fulfilled')).toBe(true);
        expect(await owed(courierId)).toBe(0n);
        // Nothing is left to recover.
        await rejects(propose(recovery(courierId, 1n)), 'ADJUSTMENT_ABOVE_RECEIVABLE');
      } finally {
        await enableOffset(false);
      }
    });

    it('is refused at approval when the policy is switched off after the proposal', async () => {
      await enableOffset(true);
      const courierId = await courier();
      await debt(courierId, 3000n);
      const id = await propose(recovery(courierId, 3000n));
      await enableOffset(false);
      await rejects(approve(id), 'ADJUSTMENT_COURIER_OFFSET_DISABLED');
      expect(await owed(courierId)).toBe(3000n);
    });
  });

  describe('expiry', () => {
    /** An already expired proposal: a direct insert, as nothing may edit an expiry time. */
    async function expired(merchantId: string) {
      const id = randomUUID();
      const terms = {
        id,
        marketId: geo.marketId,
        currency: 'YER',
        kind: 'MERCHANT_GOODWILL_CREDIT' as const,
        ruleVersion: 1,
        partyType: 'MERCHANT' as const,
        partyId: merchantId,
        amountMinor: 900n,
        reversesTransactionId: null,
        reason: 'Old goodwill',
        evidenceFileId: null,
      };
      await prisma.$executeRaw`
        INSERT INTO ledger_adjustments (id, market_id, currency, template, rule_version, party_type,
          party_id, amount_minor, reason, proposed_by, approval_hash, expires_at)
        VALUES (${id}::uuid, ${geo.marketId}::uuid, 'YER', 'MERCHANT_GOODWILL_CREDIT', 1, 'MERCHANT',
          ${merchantId}::uuid, 900, 'Old goodwill', ${randomUUID()}::uuid, ${approvalHash(terms)},
          now() - interval '1 hour')`;
      return id;
    }

    it('refuses an expired proposal and lets the job close it without posting', async () => {
      const merchantId = await merchant();
      const id = await expired(merchantId);
      await rejects(approve(id), 'ADJUSTMENT_EXPIRED');
      expect(await expiry.sweep()).toBeGreaterThanOrEqual(1);
      const done = await row(id);
      expect([done.status, done.decidedAt === null]).toEqual(['EXPIRED', false]);
      expect(await postings(id)).toBe(0);
      await rejects(approve(id), 'ADJUSTMENT_STATE');
      expect(await expiry.sweep()).toBe(0);
    });

    it('never expires a proposal early, in the service or the database', async () => {
      const id = await propose(goodwill(await merchant()));
      expect(await adjustments.expire(id)).toBe(false);
      expect((await row(id)).status).toBe('PROPOSED');
      await expect(
        prisma.$executeRaw`UPDATE ledger_adjustments SET status = 'EXPIRED', decided_at = now()
          WHERE id = ${id}::uuid`,
      ).rejects.toThrow(/expires only after/);
    });
  });

  it('is claimed by the party’s next statement', async () => {
    // A market of its own: settlement-owned test postings elsewhere are not period lines.
    const g = await world.geography(ops);
    const merchantId = await merchant(g);
    const id = await propose({ ...goodwill(merchantId, 3300n), marketId: g.marketId });
    await approve(id);
    const entries = await prisma.ledgerEntry.findMany({
      where: { transactionId: (await row(id)).ledgerTransactionId! },
      include: { account: true },
    });
    const payable = entries.find((e) => e.account.code === 'merchant_payable')!;
    expect(await prisma.settlementEntryClaim.count({ where: { ledgerEntryId: payable.id } })).toBe(
      0,
    );

    await sleep(5);
    await builder.requestManualRun({
      marketId: g.marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const claim = await prisma.settlementEntryClaim.findUniqueOrThrow({
      where: { ledgerEntryId: payable.id },
      include: { statement: true },
    });
    expect(claim.claimType).toBe('PERIOD');
    expect([claim.statement.partyId, claim.statement.payableMinor]).toEqual([merchantId, 3300n]);
    const report = await invariant.check(g.marketId, 'MERCHANT');
    expect(report.mismatches).toEqual([]);
  });

  it('claims a courier recovery on the earnings side only', async () => {
    const g = await world.geography(ops);
    await enableOffset(true, g.marketId);
    try {
      const courierId = await courier(g);
      await post(
        ['courier_receivable', 'COURIER', courierId],
        ['cash_remittance_suspense', 'PLATFORM', null],
        2000n,
        'test.adjustment',
        'adjustment_test',
        g.marketId,
      );
      const earned = await propose({
        kind: 'COURIER_GOODWILL_CREDIT',
        marketId: g.marketId,
        partyId: courierId,
        amountMinor: 5000n,
        reason: 'Goodwill for a long wait',
      });
      await approve(earned);
      const id = await propose({
        kind: 'COURIER_RECEIVABLE_RECOVERY',
        marketId: g.marketId,
        partyId: courierId,
        amountMinor: 2000n,
        reason: 'Recover the reviewed shortage',
      });
      await approve(id);
      const entries = await prisma.ledgerEntry.findMany({
        where: { transactionId: (await row(id)).ledgerTransactionId! },
        include: { account: true },
      });
      await sleep(5);
      await builder.requestManualRun({
        marketId: g.marketId,
        stream: 'COURIER_EARNINGS',
        cutoffAt: new Date(),
        actorId: randomUUID(),
      });
      const claimed = (code: string) =>
        prisma.settlementEntryClaim.count({
          where: { ledgerEntryId: entries.find((e) => e.account.code === code)!.id },
        });
      expect(await claimed('courier_payable')).toBe(1);
      // The receivable is in no settlement stream (D-038: the offset is explicit, never automatic).
      expect(await claimed('courier_receivable')).toBe(0);
      const statement = await prisma.settlementStatement.findFirstOrThrow({
        where: { partyId: courierId },
        omit: { periodStart: true },
      });
      expect(statement.payableMinor).toBe(3000n);
      expect((await invariant.check(g.marketId, 'COURIER_EARNINGS')).mismatches).toEqual([]);
    } finally {
      await enableOffset(false, g.marketId);
    }
  });

  it('serves the admin API: four eyes by two people, replay by key, no posting before approval', async () => {
    const merchantId = await merchant();
    const proposer = await world.staff('FINANCE');
    const approver = await world.staff('FINANCE');
    const http = () => world.http();
    const key = () => `adj-${randomUUID()}`;
    const body = {
      kind: 'MERCHANT_GOODWILL_CREDIT',
      marketId: geo.marketId,
      partyId: merchantId,
      amountMinor: '1800',
      reason: 'API goodwill',
    };
    await http().post('/api/v1/admin/ledger/adjustments').set(proposer).send(body).expect(400);
    const proposeKey = key();
    const created = await http()
      .post('/api/v1/admin/ledger/adjustments')
      .set(proposer)
      .set('Idempotency-Key', proposeKey)
      .send(body)
      .expect(201);
    const replay = await http()
      .post('/api/v1/admin/ledger/adjustments')
      .set(proposer)
      .set('Idempotency-Key', proposeKey)
      .send(body)
      .expect(201);
    expect(replay.body.data.id).toBe(created.body.data.id);
    const dto = created.body.data as { id: string; version: number; approvalHash: string };
    expect(created.body.data.status).toBe('PROPOSED');
    expect(await postings(dto.id)).toBe(0);

    const step = { expectedVersion: dto.version, expectedHash: dto.approvalHash };
    const own = await http()
      .post(`/api/v1/admin/ledger/adjustments/${dto.id}/approve`)
      .set(proposer)
      .set('Idempotency-Key', key())
      .send(step)
      .expect(403);
    expect(own.body.error.code).toBe('FOUR_EYES_REQUIRED');

    const approvalKey = key();
    const approved = await http()
      .post(`/api/v1/admin/ledger/adjustments/${dto.id}/approve`)
      .set(approver)
      .set('Idempotency-Key', approvalKey)
      .send(step)
      .expect(200);
    expect(approved.body.data.status).toBe('APPROVED');
    await http()
      .post(`/api/v1/admin/ledger/adjustments/${dto.id}/approve`)
      .set(approver)
      .set('Idempotency-Key', approvalKey)
      .send(step)
      .expect(200);
    expect(await postings(dto.id)).toBe(1);
    const list = await http()
      .get(`/api/v1/admin/ledger/adjustments?partyId=${merchantId}`)
      .set(approver)
      .expect(200);
    expect(list.body.data.items.map((i: { id: string }) => i.id)).toEqual([dto.id]);
    // Another operator without the approval permission is refused.
    await http()
      .post(`/api/v1/admin/ledger/adjustments/${dto.id}/approve`)
      .set(ops)
      .set('Idempotency-Key', key())
      .send(step)
      .expect(403);
  });
});
