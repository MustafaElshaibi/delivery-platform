import type { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PayoutProviderAccountService } from '../../src/modules/settlement/application/payout-provider-account.service.js';
import { PAYOUT_PROVIDER } from '../../src/modules/settlement/application/payout-provider.token.js';
import { PayoutProviderService } from '../../src/modules/settlement/application/payout-provider.service.js';
import { PayoutReturnService } from '../../src/modules/settlement/application/payout-return.service.js';
import { PayoutWebhookApplyService } from '../../src/modules/settlement/application/payout-webhook-apply.service.js';
import { PayoutWebhookInboxService } from '../../src/modules/settlement/application/payout-webhook-inbox.service.js';
import {
  type PreparePayoutInput,
  PayoutService,
} from '../../src/modules/settlement/application/payout.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import type { FakeSandboxPayoutAdapter } from '../../src/modules/settlement/infrastructure/fake-sandbox-payout.adapter.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { withOwner } from '../helpers/outgoing-money.js';

/**
 * T-SETTLEMENT-007: re-verification of a payout destination after a bank return (D-052, on by
 * default) and payout provider accounts with rotatable secrets, against real PostgreSQL.
 */

type Owner = 'PLATFORM' | 'MERCHANT';
type Account = [code: string, ownerType: Owner, ownerId: string | null];
type Method = 'BANK_TRANSFER' | 'PROVIDER';
const CASH: Account = ['platform_cash', 'PLATFORM', null];
const payableOf = (id: string): Account => ['merchant_payable', 'MERCHANT', id];
const DEBIT_NORMAL = new Set(['platform_cash', 'merchant_receivable']);
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = () => ({ userId: randomUUID() });
const BANK = { name: 'Test Holder', bankName: 'Test Bank', accountNumber: 'ACCT99887766' };
const HOUR = 3_600_000;
const BLOCKED = { code: 'PAYOUT_DESTINATION_REVERIFICATION_REQUIRED' };
const ACCOUNTS = '/api/v1/admin/settlements/payout-providers';
const POLICY = 'settlement.destination_after_return';

describe('Settlement payout follow-ups (real API and PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let builder: StatementBuilderService;
  let approvals: StatementApprovalService;
  let payouts: PayoutService;
  let provider: PayoutProviderService;
  let returns: PayoutReturnService;
  let destinations: PayoutDestinationService;
  let inbox: PayoutWebhookInboxService;
  let accounts: PayoutProviderAccountService;
  let fake: FakeSandboxPayoutAdapter;
  let world: ReturnType<typeof marketplace>;
  let finance: Auth;
  const saved = {
    provider: process.env['PAYOUT_PROVIDER'],
    key: process.env['COMMUNICATION_CREDENTIALS_KEY'],
  };
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    process.env['PAYOUT_PROVIDER'] = 'fake-sandbox';
    process.env['COMMUNICATION_CREDENTIALS_KEY'] = randomBytes(32).toString('base64');
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    builder = app.get(StatementBuilderService);
    approvals = app.get(StatementApprovalService);
    payouts = app.get(PayoutService);
    provider = app.get(PayoutProviderService);
    returns = app.get(PayoutReturnService);
    destinations = app.get(PayoutDestinationService);
    inbox = app.get(PayoutWebhookInboxService);
    accounts = app.get(PayoutProviderAccountService);
    fake = app.get<FakeSandboxPayoutAdapter>(PAYOUT_PROVIDER);
    world = marketplace(app);
    finance = await world.staff('FINANCE');
  });
  afterAll(async () => {
    // Other suites sign with the environment's secret and rotate keys over every stored value.
    await removeProviderAccounts();
    await app.close();
    for (const [name, value] of [
      ['PAYOUT_PROVIDER', saved.provider],
      ['COMMUNICATION_CREDENTIALS_KEY', saved.key],
    ] as const) {
      if (value === undefined) delete process.env[name];
      else process.env[name] = value;
    }
  });

  /** A test database keeps rows between runs; only the owner role may remove an account. */
  const removeProviderAccounts = () =>
    withOwner((db) => db.query('DELETE FROM payout_provider_accounts'));
  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) =>
    prisma.$transaction(work, { maxWait: 10_000, timeout: 30_000 });

  async function market(reverify: boolean) {
    const m = await prisma.market.create({
      data: {
        code: `pf-${randomUUID().replaceAll('-', '')}`,
        name: 'Payout follow-ups integration',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
        status: 'INACTIVE',
      },
    });
    const set = ordering(world).setPolicy;
    await set(finance, 'settlement.payouts', 'MARKET', m.id, {
      methods: ['BANK_TRANSFER', 'CASH', 'PROVIDER'],
      proposalExpiryHours: 72,
      feeBearer: 'PLATFORM',
    });
    // On is the default; only a market that keeps the account verified needs a setting.
    if (!reverify) {
      await set(finance, POLICY, 'MARKET', m.id, { requireReverification: false });
    }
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

  async function approvedStatement(marketId: string, partyId: string) {
    await sleep(5);
    await builder.requestManualRun({
      marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const read = (id: string) =>
      prisma.settlementStatement.findUniqueOrThrow({ where: { id }, omit: { periodStart: true } });
    const all = await prisma.settlementStatement.findMany({
      where: { partyId },
      orderBy: { id: 'asc' },
      select: { id: true },
    });
    const id = all.at(-1)!.id;
    for (const step of ['submit', 'approve'] as const) {
      const s = await read(id);
      await approvals[step]({
        statementId: id,
        actorId: randomUUID(),
        expectedVersion: s.version,
        expectedHash: s.contentHash,
      });
    }
    return read(id);
  }

  async function destination(
    marketId: string,
    partyId: string,
    method: Method,
    options: { verify?: boolean; accountNumber?: string; proposer?: { userId: string } } = {},
  ) {
    const id = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId,
          method,
          details: { ...BANK, accountNumber: options.accountNumber ?? BANK.accountNumber },
        },
        options.proposer ?? user(),
      ),
    );
    if (options.verify !== false) await inTx((tx) => destinations.verify(tx, id, user()));
    return id;
  }

  async function owed(amountMinor: bigint, method: Method = 'BANK_TRANSFER', reverify = true) {
    const m = await market(reverify);
    const partyId = randomUUID();
    await post(m.id, CASH, payableOf(partyId), amountMinor);
    const s = await approvedStatement(m.id, partyId);
    const destinationId = await destination(m.id, partyId, method);
    return { m, partyId, s, destinationId, method };
  }
  type Owed = Awaited<ReturnType<typeof owed>>;

  const terms = (o: Owed, amountMinor: bigint): PreparePayoutInput => ({
    partyType: 'MERCHANT',
    partyId: o.partyId,
    marketId: o.m.id,
    method: o.method,
    destinationId: o.destinationId,
    amountMinor,
  });
  const prepare = (o: Owed, amountMinor: bigint) =>
    inTx((tx) => payouts.prepare(tx, terms(o, amountMinor), user()));
  const payout = (id: string) => prisma.settlementPayout.findUniqueOrThrow({ where: { id } });
  const destinationRow = (id: string) =>
    prisma.payoutDestination.findUniqueOrThrow({ where: { id } });
  const step = async (payoutId: string) => ({
    payoutId,
    expectedVersion: (await payout(payoutId)).version,
  });
  async function approve(payoutId: string) {
    const p = await payout(payoutId);
    return inTx((tx) =>
      payouts.approve(
        tx,
        { payoutId, expectedVersion: p.version, expectedHash: p.approvalHash },
        user(),
      ),
    );
  }
  const markSent = async (payoutId: string) => {
    const input = await step(payoutId);
    return inTx((tx) =>
      payouts.markSent(tx, { ...input, externalReference: 'TRANSFER-1' }, user()),
    );
  };

  /** A payout of the whole amount that the bank accepted, not yet returned. */
  async function succeeded(o: Owed, amountMinor: bigint) {
    const id = await prepare(o, amountMinor);
    await approve(id);
    await markSent(id);
    const input = await step(id);
    await inTx((tx) => payouts.confirm(tx, { ...input, evidenceReference: 'BANK-OK-1' }, user()));
    return id;
  }
  async function proposeReturn(payoutId: string) {
    const input = await step(payoutId);
    await inTx((tx) =>
      returns.propose(tx, { ...input, evidenceReference: 'BANK-RETURN-1' }, user()),
    );
  }
  async function approveReturn(payoutId: string, input?: Awaited<ReturnType<typeof step>>) {
    const at = input ?? (await step(payoutId));
    await inTx((tx) => returns.approve(tx, at, user()));
  }
  async function returned(o: Owed, amountMinor: bigint) {
    const id = await succeeded(o, amountMinor);
    await proposeReturn(id);
    await approveReturn(id);
    return id;
  }
  const marks = (destinationId: string) =>
    prisma.auditLog.count({
      where: {
        resourceId: destinationId,
        action: 'settlement.destination_reverification_required',
      },
    });

  describe('a destination after a bank return (D-052)', () => {
    it('stays verified where the setting is turned off', async () => {
      const o = await owed(50_000n, 'BANK_TRANSFER', false);
      await returned(o, 50_000n);
      expect(await destinationRow(o.destinationId)).toMatchObject({
        status: 'VERIFIED',
        reverificationRequiredAt: null,
        reverificationPayoutId: null,
      });
      expect(await marks(o.destinationId)).toBe(0);
    });

    it('needs verification by default: refused until verified again, by the existing rules', async () => {
      const o = await owed(80_000n);
      // No stored setting reaches this market: the default alone applies.
      expect(
        await prisma.policyRevision.count({
          where: { key: POLICY, OR: [{ scope: 'PLATFORM' }, { subjectId: o.m.id }] },
        }),
      ).toBe(0);
      const paid = await succeeded(o, 30_000n);
      // Two more payouts were on their way: one only prepared, one approved.
      const prepared = await prepare(o, 20_000n);
      const approved = await prepare(o, 20_000n);
      await approve(approved);
      const before = await destinationRow(o.destinationId);
      await proposeReturn(paid);
      // A proposal alone changes nothing.
      expect(await destinationRow(o.destinationId)).toMatchObject({ status: 'VERIFIED' });
      await approveReturn(paid);

      const marked = await destinationRow(o.destinationId);
      expect(marked).toMatchObject({
        status: 'REVERIFICATION_REQUIRED',
        reverificationPayoutId: paid,
        verifiedBy: before.verifiedBy,
      });
      expect(marked.reverificationRequiredAt).not.toBeNull();
      expect(await marks(o.destinationId)).toBe(1);

      await expect(prepare(o, 10_000n)).rejects.toMatchObject(BLOCKED);
      await expect(approve(prepared)).rejects.toMatchObject(BLOCKED);
      await expect(markSent(approved)).rejects.toMatchObject(BLOCKED);
      // Refused, not cancelled: the reservations stand.
      expect(await payout(prepared)).toMatchObject({ status: 'PREPARED' });
      expect(await payout(approved)).toMatchObject({ status: 'APPROVED' });
      // The database refuses it too, whoever writes.
      await expect(
        prisma.$executeRaw`UPDATE settlement_payouts SET status = 'PROCESSING',
          executed_by = gen_random_uuid(), processing_at = now(), version = version + 1
          WHERE id = ${approved}::uuid`,
      ).rejects.toThrow(/only to a verified destination/);

      // The proposer may not verify it, exactly as the first time.
      await expect(
        inTx((tx) => destinations.verify(tx, o.destinationId, { userId: marked.proposedBy })),
      ).rejects.toMatchObject({ code: 'FOUR_EYES_REQUIRED' });
      const verifier = user();
      await inTx((tx) => destinations.verify(tx, o.destinationId, verifier));
      expect(await destinationRow(o.destinationId)).toMatchObject({
        status: 'VERIFIED',
        verifiedBy: verifier.userId,
        reverificationRequiredAt: null,
        reverificationPayoutId: null,
      });
      await approve(prepared);
      expect(await markSent(approved)).toEqual({ materialChange: false });
      expect(await prepare(o, 10_000n)).toBeDefined();
    });

    it('keeps the cancel of a waiting payout available', async () => {
      const o = await owed(60_000n);
      const paid = await succeeded(o, 20_000n);
      const waiting = await prepare(o, 40_000n);
      await proposeReturn(paid);
      await approveReturn(paid);
      const input = await step(waiting);
      await inTx((tx) => payouts.cancel(tx, { ...input, reason: 'wrong account' }, user(), false));
      expect(await payout(waiting)).toMatchObject({ status: 'CANCELLED' });
    });

    it('is marked once: a replayed approval or provider report changes nothing', async () => {
      const o = await owed(40_000n);
      const paid = await succeeded(o, 40_000n);
      await proposeReturn(paid);
      const input = await step(paid);
      const [first, second] = await Promise.allSettled([
        approveReturn(paid, input),
        approveReturn(paid, input),
      ]);
      expect([first.status, second.status].sort()).toEqual(['fulfilled', 'rejected']);
      expect(await marks(o.destinationId)).toBe(1);
      await inTx((tx) => destinations.verify(tx, o.destinationId, user()));
      await expect(approveReturn(paid)).rejects.toMatchObject({ code: 'PAYOUT_STATE' });
      expect(await destinationRow(o.destinationId)).toMatchObject({ status: 'VERIFIED' });
      expect(await marks(o.destinationId)).toBe(1);
    });

    it('marks the same account under a newer version or the other bank method, and no other', async () => {
      const o = await owed(90_000n);
      const paid = await succeeded(o, 90_000n);
      // A new version with the same account, verified before the bank returned the money.
      const newer = await destination(o.m.id, o.partyId, 'BANK_TRANSFER');
      const other = await destination(o.m.id, o.partyId, 'PROVIDER', {
        accountNumber: 'ACCT11112222',
      });
      const pending = await destination(o.m.id, o.partyId, 'BANK_TRANSFER', { verify: false });
      await proposeReturn(paid);
      await approveReturn(paid);
      expect((await destinationRow(o.destinationId)).status).toBe('RETIRED');
      expect((await destinationRow(newer)).status).toBe('REVERIFICATION_REQUIRED');
      expect((await destinationRow(other)).status).toBe('VERIFIED');
      expect((await destinationRow(pending)).status).toBe('PENDING_VERIFICATION');
      // Verifying the waiting version replaces the marked one.
      await inTx((tx) => destinations.verify(tx, pending, user()));
      expect((await destinationRow(newer)).status).toBe('RETIRED');
      expect((await destinationRow(pending)).status).toBe('VERIFIED');
    });

    it.each([1, 2, 3])(
      'never leaves a payout sendable when a return and a prepare race (run %i)',
      async () => {
        const o = await owed(70_000n);
        const paid = await succeeded(o, 30_000n);
        await proposeReturn(paid);
        const [approval, preparation] = await Promise.allSettled([
          approveReturn(paid),
          prepare(o, 40_000n),
        ]);
        expect(approval.status).toBe('fulfilled');
        expect((await destinationRow(o.destinationId)).status).toBe('REVERIFICATION_REQUIRED');
        if (preparation.status === 'fulfilled') {
          await expect(approve(preparation.value)).rejects.toMatchObject(BLOCKED);
        } else {
          expect(preparation.reason).toMatchObject(BLOCKED);
        }
      },
    );

    it.each([1, 2, 3])(
      'settles a return racing a send and a retire without deadlock (run %i)',
      async () => {
        const o = await owed(70_000n);
        const paid = await succeeded(o, 30_000n);
        const next = await prepare(o, 40_000n);
        await approve(next);
        await proposeReturn(paid);
        const [approval, sent, retired] = await Promise.allSettled([
          approveReturn(paid),
          markSent(next),
          inTx((tx) => destinations.retire(tx, o.destinationId, 'account closed', user())),
        ]);
        expect(approval.status).toBe('fulfilled');
        expect(retired.status).toBe('fulfilled');
        // Sent before the return committed, or refused: never an error from the database.
        if (sent.status === 'rejected') {
          expect(sent.reason).toMatchObject({
            code: expect.stringMatching(/^PAYOUT_/),
          });
        }
        expect((await destinationRow(o.destinationId)).status).toBe('RETIRED');
      },
    );

    it('still records a transfer already sent, and never repeats a provider call', async () => {
      const o = await owed(90_000n);
      const paid = await succeeded(o, 30_000n);
      const sent = await prepare(o, 30_000n);
      await approve(sent);
      await markSent(sent);
      await proposeReturn(paid);
      await approveReturn(paid);
      // It is at the bank already: its outcome is recorded as usual.
      const input = await step(sent);
      await inTx((tx) => payouts.confirm(tx, { ...input, evidenceReference: 'BANK-OK-2' }, user()));
      expect((await payout(sent)).status).toBe('SUCCEEDED');

      // A provider call that may or may not have arrived is not made again after the return.
      const p = await owed(90_000n, 'PROVIDER');
      const first = await prepare(p, 30_000n);
      await approve(first);
      let at = await step(first);
      await inTx((tx) => provider.requestExecution(tx, at, user()));
      fake.inject('SUCCEED_IMMEDIATELY');
      await provider.execute(first);
      expect((await payout(first)).status).toBe('SUCCEEDED');
      const second = await prepare(p, 30_000n);
      await approve(second);
      at = await step(second);
      await inTx((tx) => provider.requestExecution(tx, at, user()));
      fake.inject('TIMEOUT_BEFORE_ACCEPTANCE');
      provider.afterProviderCall = () => Promise.reject(new Error('worker stopped'));
      try {
        await expect(provider.execute(second)).rejects.toThrow('worker stopped');
      } finally {
        provider.afterProviderCall = undefined;
      }
      await proposeReturn(first);
      await approveReturn(first);
      await provider.execute(second);
      expect(fake.initiateCount(`payout:${second}`)).toBe(1);
      expect((await payout(second)).status).toBe('UNKNOWN');
    });

    it('cancels a provider payout not yet sent to the provider, and never calls it', async () => {
      const o = await owed(70_000n, 'PROVIDER');
      const first = await prepare(o, 30_000n);
      await approve(first);
      let input = await step(first);
      await inTx((tx) => provider.requestExecution(tx, input, user()));
      await provider.execute(first);
      fake.settle(`payout:${first}`);
      // The provider reports success by webhook.
      const signed = fake.signedEvent(`payout:${first}`);
      await inbox.receive({
        providerKey: 'fake-sandbox',
        rawBody: Buffer.from(signed.body),
        signatureOf: () => signed.signature,
      });
      const event = await prisma.payoutWebhookEvent.findFirstOrThrow({
        where: { providerEventId: signed.eventId },
      });
      await inTx((tx) => app.get(PayoutWebhookApplyService).process(tx, event.id));
      expect((await payout(first)).status).toBe('SUCCEEDED');

      const queued = await prepare(o, 40_000n);
      await approve(queued);
      input = await step(queued);
      await inTx((tx) => provider.requestExecution(tx, input, user()));
      await proposeReturn(first);
      await approveReturn(first);
      expect(await provider.execute(queued)).toBe('CANCELLED');
      expect(fake.initiateCount(`payout:${queued}`)).toBe(0);
      expect((await payout(queued)).status).toBe('CANCELLED');

      // And a new request is refused.
      await expect(prepare(o, 40_000n)).rejects.toMatchObject(BLOCKED);
    });

    it('lets the database keep the state honest', async () => {
      const o = await owed(10_000n);
      // Not without a returned payout of this party as the reason.
      const paid = await succeeded(o, 10_000n);
      await expect(
        prisma.$executeRaw`UPDATE payout_destinations SET status = 'REVERIFICATION_REQUIRED',
          reverification_required_at = now(), reverification_payout_id = ${paid}::uuid
          WHERE id = ${o.destinationId}::uuid`,
      ).rejects.toThrow(/follows a returned payout/);
      await proposeReturn(paid);
      await approveReturn(paid);
      // Never verified again without recording who did it, and the details never change.
      await expect(
        prisma.$executeRaw`UPDATE payout_destinations SET status = 'VERIFIED',
          reverification_required_at = NULL, reverification_payout_id = NULL
          WHERE id = ${o.destinationId}::uuid`,
      ).rejects.toThrow(/records a new verification/);
      await expect(
        prisma.$executeRaw`UPDATE payout_destinations SET masked_details = 'x'
          WHERE id = ${o.destinationId}::uuid`,
      ).rejects.toThrow(/immutable/);
      await expect(
        prisma.$executeRaw`UPDATE payout_destinations SET status = 'VERIFIED',
          verified_by = proposed_by, verified_at = now(),
          reverification_required_at = NULL, reverification_payout_id = NULL
          WHERE id = ${o.destinationId}::uuid`,
      ).rejects.toThrow(/four_eyes/);
    });

    it('shows the state and its reason to Finance', async () => {
      const o = await owed(10_000n);
      const paid = await returned(o, 10_000n);
      const res = await http()
        .get(`/api/v1/admin/settlements/destinations?partyId=${o.partyId}`)
        .set(finance)
        .expect(200);
      expect(res.body.data.items).toEqual([
        expect.objectContaining({
          id: o.destinationId,
          status: 'REVERIFICATION_REQUIRED',
          reverificationPayoutId: paid,
          reverificationRequiredAt: expect.any(String),
        }),
      ]);
    });
  });

  describe('payout provider accounts', () => {
    let admin: Auth;
    const secretOf = (n: string) => `secret-${n}-${randomUUID()}`;
    const rotate = (auth: Auth, body: object, key = 'fake-sandbox') =>
      http().put(`${ACCOUNTS}/${key}/webhook-secret`).set(auth).send(body);
    const version = async () =>
      (await accounts.overview()).providers.find((p) => p.providerKey === 'fake-sandbox')!.version;
    const nowSeconds = () => Math.floor(Date.now() / 1000);

    /** Delivers one fresh event signed with `secret` (the environment's when omitted). */
    async function deliver(secret?: string, at = nowSeconds()) {
      const body = JSON.stringify({
        id: randomUUID(),
        type: 'payout.unrelated',
        livemode: false,
        created: at,
        data: {},
      });
      const signature = fake.sign(at, body, secret);
      return inbox.receive({
        providerKey: 'fake-sandbox',
        rawBody: Buffer.from(body),
        signatureOf: () => signature,
        nowSeconds: at,
      });
    }
    const refused = (secret?: string, at?: number) =>
      expect(deliver(secret, at)).rejects.toMatchObject({ status: 400 });

    /** No account may be deleted, so each test starts from the current version. */
    async function store(secret: string, overlapHours: number) {
      return rotate(admin, {
        webhookSigningSecret: secret,
        overlapHours,
        expectedVersion: await version(),
      }).expect(200);
    }

    beforeAll(async () => {
      admin = await world.staff('FINANCE');
      await removeProviderAccounts();
    });

    it('takes the permission and a recent sign-in of payment credentials', async () => {
      const support = await world.staff('SUPPORT');
      await http().get(ACCOUNTS).expect(401);
      await http().get(ACCOUNTS).set(support).expect(403);
      await rotate(support, {
        webhookSigningSecret: secretOf('x'),
        overlapHours: 1,
        expectedVersion: 0,
      }).expect(403);
      const stale = await world.staff('FINANCE');
      const session = await prisma.userSession.findFirstOrThrow({
        orderBy: { createdAt: 'desc' },
      });
      await prisma.userSession.update({
        where: { id: session.id },
        data: { recentAuthAt: new Date(Date.now() - 24 * HOUR) },
      });
      const response = await rotate(stale, {
        webhookSigningSecret: secretOf('x'),
        overlapHours: 1,
        expectedVersion: 0,
      }).expect(403);
      expect(response.body.error.code).toBe('RECENT_AUTH_REQUIRED');
      const retire = await http()
        .delete(`${ACCOUNTS}/fake-sandbox/previous-webhook-secret`)
        .set(stale)
        .send({ expectedVersion: 0 })
        .expect(403);
      expect(retire.body.error.code).toBe('RECENT_AUTH_REQUIRED');
    });

    it('keeps an environment with only the variable working, then replaces it with an overlap', async () => {
      expect(await deliver()).toBe('new');
      const first = secretOf('first');
      const stored = await store(first, 24);
      expect(stored.body.data.providers).toEqual([
        expect.objectContaining({
          providerKey: 'fake-sandbox',
          secretSource: 'ACCOUNT',
          previousSecretValidUntil: expect.any(String),
        }),
      ]);
      expect(await deliver(first)).toBe('new');
      // The environment's secret still counts during the overlap, not after it.
      expect(await deliver()).toBe('new');
      await refused(undefined, nowSeconds() + 25 * 3600);
      expect(await deliver(first, nowSeconds() + 25 * 3600)).toBe('new');
      await refused(secretOf('unknown'));

      const second = secretOf('second');
      await store(second, 1);
      expect(await deliver(second)).toBe('new');
      expect(await deliver(first)).toBe('new');
      // The secret before that stopped at the second rotation.
      await refused();
      await refused(first, nowSeconds() + 2 * 3600);
    });

    it('stops the replaced secret at once on request, or with no overlap', async () => {
      const first = secretOf('a');
      const second = secretOf('b');
      await store(first, 0);
      await store(second, 12);
      expect(await deliver(first)).toBe('new');
      const retired = await http()
        .delete(`${ACCOUNTS}/fake-sandbox/previous-webhook-secret`)
        .set(admin)
        .send({ expectedVersion: await version() })
        .expect(200);
      expect(retired.body.data.providers[0].previousSecretValidUntil).toBeNull();
      await refused(first);
      expect(await deliver(second)).toBe('new');
      const nothing = await http()
        .delete(`${ACCOUNTS}/fake-sandbox/previous-webhook-secret`)
        .set(admin)
        .send({ expectedVersion: await version() })
        .expect(409);
      expect(nothing.body.error.code).toBe('PAYOUT_SECRET_NO_PREVIOUS');

      const third = secretOf('c');
      await store(third, 0);
      await refused(second);
      expect(await deliver(third)).toBe('new');
    });

    it('never returns or records a secret, and stores it sealed', async () => {
      const first = secretOf('plain-one');
      const second = secretOf('plain-two');
      await store(first, 2);
      const stored = await store(second, 2);
      const read = await http().get(ACCOUNTS).set(admin).expect(200);
      const row = await prisma.payoutProviderAccount.findUniqueOrThrow({
        where: { providerKey: 'fake-sandbox' },
      });
      expect(row.encryptedWebhookSecret).toMatch(/^v2\./);
      expect(row.encryptedPreviousWebhookSecret).toMatch(/^v2\./);
      const audits = await prisma.auditLog.findMany({
        where: { resourceType: 'payout_provider_account', resourceId: row.id },
      });
      expect(audits.map((a) => a.action)).toContain('settlement.payout_provider_secret_rotated');
      const visible = JSON.stringify([stored.body, read.body, audits.map((a) => a.metadata), row]);
      for (const secret of [first, second]) expect(visible).not.toContain(secret);
      expect(JSON.stringify([stored.body, read.body])).not.toMatch(/encrypted|v2\./);
    });

    it('refuses a stale version, the same value, a bad value and another provider', async () => {
      const current = secretOf('current');
      await store(current, 1);
      const at = await version();
      const body = { webhookSigningSecret: secretOf('next'), overlapHours: 1, expectedVersion: at };
      expect(
        (await rotate(admin, { ...body, expectedVersion: at - 1 }).expect(409)).body.error.code,
      ).toBe('PAYOUT_PROVIDER_ACCOUNT_CHANGED');
      expect(
        (await rotate(admin, { ...body, webhookSigningSecret: current }).expect(400)).body.error
          .code,
      ).toBe('PAYOUT_SECRET_UNCHANGED');
      const short = await rotate(admin, { ...body, webhookSigningSecret: 'tooshort' }).expect(400);
      expect(JSON.stringify(short.body)).not.toContain('tooshort');
      await rotate(admin, { ...body, overlapHours: 169 }).expect(400);
      expect((await rotate(admin, body, 'some-real-provider').expect(400)).body.error.code).toBe(
        'PAYOUT_PROVIDER_NOT_AVAILABLE',
      );
      expect(await version()).toBe(at);
    });

    it('lets one of two concurrent rotations win', async () => {
      const at = await version();
      const send = () =>
        rotate(admin, {
          webhookSigningSecret: secretOf('race'),
          overlapHours: 1,
          expectedVersion: at,
        });
      const results = await Promise.all([send(), send()]);
      expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
      expect(await version()).toBe(at + 1);
    });

    it('proves the constraints: no plaintext, a bounded overlap, no deletion', async () => {
      await store(secretOf('base'), 1);
      const where = { providerKey: 'fake-sandbox' };
      await expect(
        prisma.payoutProviderAccount.update({
          where,
          data: { encryptedWebhookSecret: 'plaintext-secret' },
        }),
      ).rejects.toThrow(/payout_provider_accounts_values_check/);
      await expect(
        prisma.$executeRaw`UPDATE payout_provider_accounts
          SET previous_secret_expires_at = rotated_at + interval '8 days'`,
      ).rejects.toThrow(/payout_provider_accounts_overlap_check/);
      await expect(
        prisma.$executeRaw`UPDATE payout_provider_accounts
          SET previous_secret_expires_at = NULL
          WHERE encrypted_previous_webhook_secret IS NOT NULL`,
      ).rejects.toThrow(/payout_provider_accounts_overlap_check/);
      // The runtime role cannot remove the account and so bring the environment's secret back.
      await expect(prisma.payoutProviderAccount.delete({ where })).rejects.toThrow(
        /permission denied/,
      );
    });
  });
});
