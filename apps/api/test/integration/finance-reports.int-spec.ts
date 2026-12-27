import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { catalogueAccount } from '../../src/modules/ledger/domain/account-catalogue.js';
import { LedgerService, PostingService } from '../../src/modules/ledger/ledger.public.js';
import { CollectionService } from '../../src/modules/settlement/application/collection.service.js';
import { PayoutDestinationService } from '../../src/modules/settlement/application/payout-destination.service.js';
import { PayoutReturnService } from '../../src/modules/settlement/application/payout-return.service.js';
import { PayoutService } from '../../src/modules/settlement/application/payout.service.js';
import { StatementApprovalService } from '../../src/modules/settlement/application/statement-approval.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-SETTLEMENT-005: finance overview, income summary, movements and the payout report against real
 * PostgreSQL. The golden market posts through the real posting rules and the real settlement
 * services; ledger rows are immutable, so every scenario has its own market.
 */

const REPORTS = '/api/v1/admin/accounting/ledger-reports';
const SETTLEMENT = '/api/v1/admin/settlements/reports';
const TRIAL = '/api/v1/admin/accounting/trial-balance';
const BIG = 9_007_199_254_740_993n; // 2^53 + 1
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));
const user = () => ({ userId: randomUUID() });

function csvRows(text: string): string[][] {
  return text
    .split('\r\n')
    .filter((line) => line.length > 0)
    .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]!.replaceAll('""', '"')));
}

interface KindLine {
  kind: string;
  reversal: boolean;
  debitMinor: string;
  creditMinor: string;
  transactionCount: number;
  netMinor?: string;
}
interface AccountLine {
  code: string;
  openingMinor: string;
  periodDebitMinor: string;
  periodCreditMinor: string;
  closingMinor: string;
  balanceMinor: string;
  contraMinor: string;
  netMinor: string;
  ownersWithBalance: number;
  kinds: KindLine[];
}
const byCode = (lines: AccountLine[]) => new Map(lines.map((l) => [l.code, l]));

describe('Finance reports (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let posting: PostingService;
  let builder: StatementBuilderService;
  let approvals: StatementApprovalService;
  let payouts: PayoutService;
  let returns: PayoutReturnService;
  let destinations: PayoutDestinationService;
  let collections: CollectionService;
  let world: ReturnType<typeof marketplace>;
  let finance: Auth;
  let ops: Auth;
  let support: Auth;

  const inTx = <T>(work: (tx: TransactionClient) => Promise<T>) => prisma.$transaction(work);

  async function market(currencyCode: 'YER' | 'USD' = 'YER') {
    const m = await prisma.market.create({
      data: {
        code: `fr-${randomUUID().replaceAll('-', '')}`,
        name: 'Finance reports integration',
        currencyCode,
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

  const record = (marketId: string, rule: string, input: Record<string, unknown>) =>
    inTx(async (tx) => {
      const result = await posting.record(tx, {
        rule,
        sourceId: randomUUID(),
        marketId,
        currency: 'YER',
        input,
      });
      return result!.transactionId;
    });

  /** A raw two-line posting outside the rules (large amounts, unknown codes, mismatches). */
  async function post(
    marketId: string,
    currency: string,
    debit: [code: string, owner: 'PLATFORM' | 'MERCHANT', id: string | null],
    credit: [code: string, owner: 'PLATFORM' | 'MERCHANT', id: string | null],
    amountMinor: bigint,
    kind = 'test.finance',
  ) {
    return inTx(async (tx) => {
      const ensure = ([code, ownerType, ownerId]: typeof debit, unknownSide: 'DEBIT' | 'CREDIT') =>
        ledger.ensureAccount(tx, {
          code,
          ownerType,
          ownerId,
          marketId,
          currency,
          normalSide: catalogueAccount(code)?.normalSide ?? unknownSide,
        });
      const from = await ensure(debit, 'DEBIT');
      const to = await ensure(credit, 'CREDIT');
      return ledger.post(tx, {
        kind,
        sourceType: 'finance_report_test',
        sourceId: randomUUID(),
        marketId,
        lines: [
          { accountId: from.id, direction: 'DEBIT', currency, amountMinor },
          { accountId: to.id, direction: 'CREDIT', currency, amountMinor },
        ],
      });
    });
  }

  const statement = (id: string) =>
    prisma.settlementStatement.findUniqueOrThrow({ where: { id }, omit: { periodStart: true } });
  const payout = (id: string) => prisma.settlementPayout.findUniqueOrThrow({ where: { id } });
  const step = async (payoutId: string) => ({
    payoutId,
    expectedVersion: (await payout(payoutId)).version,
  });

  async function approvedStatements(marketId: string) {
    await sleep(5);
    await builder.requestManualRun({
      marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const drafts = await prisma.settlementStatement.findMany({
      where: { marketId, status: 'DRAFT' },
      select: { id: true },
    });
    for (const { id } of drafts) {
      for (const name of ['submit', 'approve'] as const) {
        const s = await statement(id);
        await approvals[name]({
          statementId: id,
          actorId: randomUUID(),
          expectedVersion: s.version,
          expectedHash: s.contentHash,
        });
      }
    }
  }

  async function destination(marketId: string, partyId: string) {
    const id = await inTx((tx) =>
      destinations.propose(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId,
          method: 'BANK_TRANSFER',
          details: { name: 'Test Holder', bankName: 'Test Bank', accountNumber: 'ACCT99887766' },
        },
        user(),
      ),
    );
    await inTx((tx) => destinations.verify(tx, id, user()));
    return id;
  }

  async function prepared(
    marketId: string,
    partyId: string,
    destinationId: string,
    amount: bigint,
  ) {
    return inTx((tx) =>
      payouts.prepare(
        tx,
        {
          partyType: 'MERCHANT',
          partyId,
          marketId,
          method: 'BANK_TRANSFER',
          destinationId,
          amountMinor: amount,
        },
        user(),
      ),
    );
  }

  /** Approved, sent and confirmed by three different people. */
  async function pay(marketId: string, partyId: string, destinationId: string, amount: bigint) {
    const id = await prepared(marketId, partyId, destinationId, amount);
    const p = await payout(id);
    await inTx((tx) =>
      payouts.approve(
        tx,
        { payoutId: id, expectedVersion: p.version, expectedHash: p.approvalHash },
        user(),
      ),
    );
    const sent = { ...(await step(id)), externalReference: 'REF-SENT' };
    await inTx((tx) => payouts.markSent(tx, sent, user()));
    const confirmed = { ...(await step(id)), evidenceReference: 'BANK-LINE-1' };
    await inTx((tx) => payouts.confirm(tx, confirmed, user()));
    return id;
  }

  const get = (path: string, query: Record<string, string>, auth: Auth = finance) =>
    world.http().get(path).query(query).set(auth);
  const data = async (path: string, query: Record<string, string>) =>
    (await get(path, query).expect(200)).body.data;
  const range = (marketId: string, from: Date, to: Date) => ({
    marketId,
    from: from.toISOString(),
    to: to.toISOString(),
  });

  const golden = {} as {
    marketId: string;
    merchant: string;
    courier: string;
    start: Date;
    /** After the order postings, before settlement. */
    middle: Date;
    end: Date;
    payoutId: string;
    returnedId: string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    posting = app.get(PostingService);
    builder = app.get(StatementBuilderService);
    approvals = app.get(StatementApprovalService);
    payouts = app.get(PayoutService);
    returns = app.get(PayoutReturnService);
    destinations = app.get(PayoutDestinationService);
    collections = app.get(CollectionService);
    world = marketplace(app);
    finance = await world.staff('FINANCE');
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    await buildGoldenMarket();
  }, 120_000);
  afterAll(async () => {
    await app.close();
  });

  async function buildGoldenMarket() {
    const m = await market();
    const [merchant, courier, customer, storeMerchant] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    golden.marketId = m.id;
    golden.merchant = merchant;
    golden.courier = courier;
    golden.start = new Date();
    await sleep(20);
    const totals = {
      deliveryFeeMinor: 80_000n,
      serviceFeeMinor: 0n,
      taxMinor: 0n,
      commissionMinor: 36_743n,
    };
    const worked = {
      ...totals,
      commissionBaseMinor: 244_950n,
      platformDiscountMinor: 15_000n,
      exactPayableMinor: 309_950n,
    };
    await record(m.id, 'cash.delivery_collected.platform_courier', {
      ...worked,
      deliveryMode: 'PLATFORM_ONLY',
      merchantId: merchant,
      courierId: courier,
      cashRoundingMinor: 50n,
      payableMinor: 310_000n,
      collectedMinor: 310_000n,
    });
    // A rounding loss.
    await record(m.id, 'cash.delivery_collected.platform_courier', {
      ...totals,
      deliveryMode: 'PLATFORM_ONLY',
      merchantId: merchant,
      courierId: courier,
      commissionBaseMinor: 229_940n,
      platformDiscountMinor: 0n,
      exactPayableMinor: 309_940n,
      cashRoundingMinor: -40n,
      payableMinor: 309_900n,
      collectedMinor: 309_900n,
    });
    await record(m.id, 'online.captured', { capturedMinor: 309_950n });
    await record(m.id, 'online.provider_fee', { feeMinor: 9_300n });
    await record(m.id, 'online.order_completed.platform_courier', {
      ...worked,
      deliveryMode: 'PLATFORM_ONLY',
      merchantId: merchant,
      openPrepaymentMinor: 309_950n,
    });
    await record(m.id, 'online.captured', { capturedMinor: 10_000n });
    await record(m.id, 'refund.liability.prepayment', {
      customerId: customer,
      amountMinor: 10_000n,
    });
    await record(m.id, 'refund.disbursed', { customerId: customer, amountMinor: 4_000n });
    await record(m.id, 'courier.payout_accrued', { courierId: courier, payoutMinor: 60_000n });
    await record(m.id, 'compensation.accrued.merchant', {
      beneficiaryId: merchant,
      amountMinor: 25_000n,
    });
    await record(m.id, 'cash.delivery_collected.merchant_courier', {
      ...worked,
      deliveryMode: 'STORE_ONLY',
      merchantId: storeMerchant,
      cashRoundingMinor: 50n,
      payableMinor: 310_000n,
    });
    await sleep(20);
    golden.middle = new Date();
    await sleep(20);

    await approvedStatements(m.id);
    const destinationId = await destination(m.id, merchant);
    golden.payoutId = await pay(m.id, merchant, destinationId, 200_000n);
    const fee = { ...(await step(golden.payoutId)), feeMinor: 500n, reference: 'FEE-LINE' };
    await inTx((tx) => payouts.recordFee(tx, fee, user()));
    golden.returnedId = await pay(m.id, merchant, destinationId, 100_000n);
    const proposed = { ...(await step(golden.returnedId)), evidenceReference: 'RETURN-LINE' };
    await inTx((tx) => returns.propose(tx, proposed, user()));
    const approvedReturn = await step(golden.returnedId);
    await inTx((tx) => returns.approve(tx, approvedReturn, user()));
    const receivable = await prisma.settlementStatement.findFirstOrThrow({
      where: { marketId: m.id, partyId: storeMerchant },
      omit: { periodStart: true },
    });
    const collectionId = await inTx((tx) =>
      collections.record(
        tx,
        {
          statementId: receivable.id,
          amountMinor: 21_793n,
          channel: 'BANK_TRANSFER',
          externalReference: 'COLLECT-1',
        },
        user(),
      ),
    );
    await inTx((tx) => collections.confirm(tx, collectionId, user()));
    await sleep(20);
    golden.end = new Date();
  }

  it('reports the golden income summary and balances it against the other accounts', async () => {
    const report = await data(
      `${REPORTS}/income-summary`,
      range(golden.marketId, golden.start, golden.end),
    );
    expect(report).toMatchObject({
      marketId: golden.marketId,
      currency: 'YER',
      reviewStatus: 'DEVELOPMENT',
      totalRevenueMinor: '387032',
      totalExpenseMinor: '139800',
      operatingResultMinor: '247232',
      check: { otherAccountsNetDebitMinor: '247232', balanced: true },
      unclassified: [],
    });
    const lines = byCode(report.lines);
    expect(Object.fromEntries([...lines].map(([code, l]) => [code, l.netMinor]))).toEqual({
      cash_rounding_result: '60',
      expense_courier_cost: '60000',
      expense_merchant_compensation: '25000',
      expense_platform_discount: '45000',
      expense_processing_fees: '9800',
      revenue_commission: '146972',
      revenue_delivery_fee: '240000',
    });
    expect(lines.get('revenue_commission')!.kinds).toEqual([
      expect.objectContaining({
        kind: 'cash.delivery_collected',
        reversal: false,
        netMinor: '110229',
        transactionCount: 3,
      }),
      expect.objectContaining({ kind: 'online.order_completed', netMinor: '36743' }),
    ]);
    expect(lines.get('cash_rounding_result')!.kinds).toEqual([
      expect.objectContaining({ debitMinor: '40', creditMinor: '100', netMinor: '60' }),
    ]);
  });

  it('reports movements with reversals as their own rows', async () => {
    const whole = await data(
      `${REPORTS}/movements`,
      range(golden.marketId, golden.start, golden.end),
    );
    const payable = byCode(whole.accounts).get('merchant_payable')!;
    expect(payable).toMatchObject({
      openingMinor: '0',
      periodDebitMinor: '315000',
      periodCreditMinor: '749611',
      closingMinor: '434611',
    });
    expect(payable.kinds).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          kind: 'payout.settled',
          reversal: false,
          debitMinor: '300000',
          transactionCount: 2,
        }),
        expect.objectContaining({
          kind: 'payout.settled',
          reversal: true,
          creditMinor: '100000',
          transactionCount: 1,
        }),
        expect.objectContaining({ kind: 'settlement.normalised', debitMinor: '15000' }),
        expect.objectContaining({ kind: 'compensation.accrued', creditMinor: '25000' }),
      ]),
    );

    // From the middle instant the order postings are the opening balance.
    const later = await data(
      `${REPORTS}/movements`,
      range(golden.marketId, golden.middle, golden.end),
    );
    expect(byCode(later.accounts).get('merchant_payable')).toMatchObject({
      openingMinor: '649611',
      periodDebitMinor: '315000',
      periodCreditMinor: '100000',
      closingMinor: '434611',
    });
    expect(byCode(later.accounts).get('revenue_commission')).toMatchObject({
      openingMinor: '146972',
      closingMinor: '146972',
      kinds: [],
    });
    const result = await data(
      `${REPORTS}/income-summary`,
      range(golden.marketId, golden.middle, golden.end),
    );
    expect(result).toMatchObject({
      operatingResultMinor: '-500',
      check: { otherAccountsNetDebitMinor: '-500', balanced: true },
    });
  });

  it('agrees with the trial balance, at an instant and as the difference of two', async () => {
    const trial = async (asOf: Date) => {
      const body = await data(TRIAL, {
        marketId: golden.marketId,
        currency: 'YER',
        asOf: asOf.toISOString(),
      });
      const sums = new Map<string, bigint>();
      for (const a of body.accounts as { code: string; balanceMinor: string }[]) {
        sums.set(a.code, (sums.get(a.code) ?? 0n) + BigInt(a.balanceMinor));
      }
      return sums;
    };
    const position = await data(`${REPORTS}/financial-position`, {
      marketId: golden.marketId,
      asOf: golden.end.toISOString(),
    });
    expect(position).toMatchObject({
      totalAssetsMinor: '747843',
      totalLiabilitiesMinor: '500611',
      totalEquityMinor: '0',
      cumulativeResultMinor: '247232',
      balanced: true,
      unclassified: [],
    });
    const atEnd = await trial(golden.end);
    for (const account of position.accounts as AccountLine[]) {
      expect(account.balanceMinor).toBe(atEnd.get(account.code)!.toString());
    }
    const balances = byCode(position.accounts);
    // The bank paid out more than it received: the whole balance is on the wrong side.
    expect(balances.get('bank_clearing')).toMatchObject({
      balanceMinor: '-178707',
      contraMinor: '178707',
      ownersWithBalance: 1,
    });
    expect(balances.get('courier_cash_in_hand')).toMatchObject({
      balanceMinor: '619900',
      contraMinor: '0',
    });
    expect(balances.get('merchant_receivable')).toMatchObject({
      balanceMinor: '0',
      contraMinor: '0',
      ownersWithBalance: 0,
    });
    expect(balances.get('refunds_payable')).toMatchObject({ balanceMinor: '6000' });

    const summary = await data(
      `${REPORTS}/income-summary`,
      range(golden.marketId, golden.middle, golden.end),
    );
    const before = await trial(new Date(golden.middle.getTime() - 1));
    for (const line of summary.lines as AccountLine[]) {
      expect(line.netMinor).toBe(
        ((atEnd.get(line.code) ?? 0n) - (before.get(line.code) ?? 0n)).toString(),
      );
    }
  });

  it('reports payouts, fees, returns and collections and matches them to the ledger', async () => {
    const report = await data(
      `${SETTLEMENT}/payouts`,
      range(golden.marketId, golden.start, golden.end),
    );
    expect(report.settled).toEqual([
      {
        stream: 'MERCHANT',
        partyType: 'MERCHANT',
        method: 'BANK_TRANSFER',
        count: 2,
        amountMinor: '300000',
        feeMinor: '500',
      },
    ]);
    expect(report.returned).toEqual([
      {
        stream: 'MERCHANT',
        partyType: 'MERCHANT',
        method: 'BANK_TRANSFER',
        count: 1,
        amountMinor: '100000',
      },
    ]);
    expect(report.collections).toEqual([
      { channel: 'BANK_TRANSFER', count: 1, amountMinor: '21793' },
    ]);
    expect(
      Object.fromEntries(
        (report.ledgerCheck as { check: string; reportMinor: string; ledgerMinor: string }[]).map(
          (c) => [c.check, [c.reportMinor, c.ledgerMinor]],
        ),
      ),
    ).toEqual({
      SETTLED: ['300000', '300000'],
      FEE: ['500', '500'],
      RETURNED: ['100000', '100000'],
      COLLECTION: ['21793', '21793'],
    });
    expect(report).toMatchObject({ matches: true, differenceCount: 0, differences: [] });

    // Nothing happened in the settlement flow before the middle instant.
    const earlier = await data(
      `${SETTLEMENT}/payouts`,
      range(golden.marketId, golden.start, golden.middle),
    );
    expect(earlier).toMatchObject({
      settled: [],
      returned: [],
      collections: [],
      matches: true,
    });
  });

  it('takes both period ends inclusively, to the millisecond', async () => {
    const m = await market();
    const times: Date[] = [];
    for (const amount of [100n, 200n, 400n]) {
      const posted = await post(
        m.id,
        'YER',
        ['platform_cash', 'PLATFORM', null],
        ['revenue_commission', 'PLATFORM', null],
        amount,
      );
      const row = await prisma.ledgerTransaction.findUniqueOrThrow({
        where: { id: posted.transactionId },
      });
      times.push(row.occurredAt);
      await sleep(10);
    }
    const [first, second, third] = times as [Date, Date, Date];
    const revenue = async (from: Date, to: Date) =>
      (await data(`${REPORTS}/income-summary`, range(m.id, from, to))).totalRevenueMinor as string;
    expect(await revenue(first, third)).toBe('700');
    expect(await revenue(second, second)).toBe('200');
    expect(await revenue(new Date(first.getTime() + 1), new Date(third.getTime() - 1))).toBe('200');
    const movements = await data(`${REPORTS}/movements`, range(m.id, second, second));
    expect(byCode(movements.accounts).get('platform_cash')).toMatchObject({
      openingMinor: '100',
      periodDebitMinor: '200',
      closingMinor: '300',
    });
  });

  it('keeps amounts beyond 2^53 exact and never mixes markets or currencies', async () => {
    const m = await market('USD');
    const from = new Date(Date.now() - 60_000);
    await post(
      m.id,
      'USD',
      ['platform_cash', 'PLATFORM', null],
      ['revenue_commission', 'PLATFORM', null],
      BIG,
    );
    await post(
      m.id,
      'USD',
      ['platform_cash', 'PLATFORM', null],
      ['merchant_payable', 'MERCHANT', randomUUID()],
      BIG,
    );
    const to = new Date(Date.now() + 1_000);
    const summary = await data(`${REPORTS}/income-summary`, range(m.id, from, to));
    expect(summary).toMatchObject({
      currency: 'USD',
      totalRevenueMinor: BIG.toString(),
      operatingResultMinor: BIG.toString(),
      check: { balanced: true },
    });
    const position = await data(`${REPORTS}/financial-position`, {
      marketId: m.id,
      asOf: to.toISOString(),
    });
    expect(position).toMatchObject({
      totalAssetsMinor: (BIG * 2n).toString(),
      totalLiabilitiesMinor: BIG.toString(),
      balanced: true,
    });
    const movements = await data(`${REPORTS}/movements`, range(m.id, from, to));
    expect(byCode(movements.accounts).get('platform_cash')!.closingMinor).toBe(
      (BIG * 2n).toString(),
    );
    // The golden market is unchanged by this one, and the other currency is refused.
    const golds = await data(`${REPORTS}/income-summary`, range(golden.marketId, from, to));
    expect(golds.totalRevenueMinor).toBe('387032');
    await get(`${REPORTS}/income-summary`, {
      ...range(m.id, from, to),
      currency: 'YER',
    }).expect(404);
  });

  it('never drops a code the catalogue does not know', async () => {
    const m = await market();
    const from = new Date(Date.now() - 60_000);
    await post(
      m.id,
      'YER',
      ['platform_cash', 'PLATFORM', null],
      ['mystery_account', 'PLATFORM', null],
      77n,
    );
    const to = new Date(Date.now() + 1_000);
    const summary = await data(`${REPORTS}/income-summary`, range(m.id, from, to));
    expect(summary).toMatchObject({
      operatingResultMinor: '0',
      check: { balanced: false },
      unclassified: [{ code: 'mystery_account', periodDebitMinor: '0', periodCreditMinor: '77' }],
    });
    const position = await data(`${REPORTS}/financial-position`, {
      marketId: m.id,
      asOf: to.toISOString(),
    });
    expect(position).toMatchObject({
      balanced: false,
      unclassified: [{ code: 'mystery_account', netDebitMinor: '-77' }],
    });
  });

  it('shows a ledger posting without a payout as a mismatch', async () => {
    const m = await market();
    const from = new Date(Date.now() - 60_000);
    const posted = await post(
      m.id,
      'YER',
      ['merchant_payable', 'MERCHANT', randomUUID()],
      ['bank_clearing', 'PLATFORM', null],
      900n,
      'payout.settled',
    );
    const report = await data(
      `${SETTLEMENT}/payouts`,
      range(m.id, from, new Date(Date.now() + 1_000)),
    );
    expect(report.matches).toBe(false);
    expect(report.settled).toEqual([]);
    expect(report.ledgerCheck[0]).toMatchObject({
      check: 'SETTLED',
      reportMinor: '0',
      ledgerMinor: '900',
      matches: false,
    });
    expect(report.differences).toEqual([
      {
        check: 'SETTLED',
        result: 'NO_RECORD',
        recordId: null,
        ledgerTransactionId: posted.transactionId,
        reportMinor: null,
        ledgerMinor: '900',
      },
    ]);
  });

  it('shows a payout whose posting is missing as a mismatch', async () => {
    const m = await market();
    const merchant = randomUUID();
    const from = new Date();
    await post(
      m.id,
      'YER',
      ['platform_cash', 'PLATFORM', null],
      ['merchant_payable', 'MERCHANT', merchant],
      1_000n,
      'test.finance',
    );
    await approvedStatements(m.id);
    const id = await pay(m.id, merchant, await destination(m.id, merchant), 1_000n);
    const posted = (await payout(id)).ledgerTransactionId!;
    const missing = randomUUID();
    // Only the table owner can break the link: the row is immutable to the application.
    const owner = new pg.Client({ connectionString: process.env['MIGRATION_DATABASE_URL'] });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query("SET LOCAL session_replication_role = 'replica'");
      await owner.query('UPDATE settlement_payouts SET ledger_transaction_id = $2 WHERE id = $1', [
        id,
        missing,
      ]);
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
    const report = await data(
      `${SETTLEMENT}/payouts`,
      range(m.id, from, new Date(Date.now() + 1_000)),
    );
    expect(report.matches).toBe(false);
    expect(report.differences).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ result: 'NO_RECORD', ledgerTransactionId: posted }),
        expect.objectContaining({
          result: 'NO_POSTING',
          recordId: id,
          ledgerTransactionId: missing,
          reportMinor: '1000',
          ledgerMinor: null,
        }),
      ]),
    );
  });

  it('snapshots what is in flight', async () => {
    const m = await market();
    const [paid, owing] = [randomUUID(), randomUUID()];
    await post(
      m.id,
      'YER',
      ['platform_cash', 'PLATFORM', null],
      ['merchant_payable', 'MERCHANT', paid],
      5_000n,
    );
    await post(
      m.id,
      'YER',
      ['merchant_receivable', 'MERCHANT', owing],
      ['revenue_commission', 'PLATFORM', null],
      700n,
    );
    await approvedStatements(m.id);
    const receivable = await prisma.settlementStatement.findFirstOrThrow({
      where: { marketId: m.id, partyId: owing },
      select: { id: true },
    });
    await inTx((tx) =>
      collections.record(
        tx,
        {
          statementId: receivable.id,
          amountMinor: 300n,
          channel: 'CASH',
          externalReference: 'COLLECT-2',
        },
        user(),
      ),
    );
    await prepared(m.id, paid, await destination(m.id, paid), 2_000n);
    // A third party's statement waits for approval.
    await post(
      m.id,
      'YER',
      ['platform_cash', 'PLATFORM', null],
      ['merchant_payable', 'MERCHANT', randomUUID()],
      10n,
    );
    await sleep(5);
    await builder.requestManualRun({
      marketId: m.id,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const draft = await prisma.settlementStatement.findFirstOrThrow({
      where: { marketId: m.id, status: 'DRAFT', netMinor: 10n },
      omit: { periodStart: true },
    });
    await approvals.submit({
      statementId: draft.id,
      actorId: randomUUID(),
      expectedVersion: draft.version,
      expectedHash: draft.contentHash,
    });

    const report = await data(`${SETTLEMENT}/in-flight`, { marketId: m.id });
    expect(report).toMatchObject({
      currency: 'YER',
      payouts: [
        { status: 'PREPARED', count: 1, amountMinor: '2000' },
        { status: 'APPROVED', count: 0, amountMinor: '0' },
        { status: 'PROCESSING', count: 0, amountMinor: '0' },
        { status: 'UNKNOWN', count: 0, amountMinor: '0' },
      ],
      statements: {
        pendingApprovalCount: 1,
        payable: { count: 1, amountMinor: '5000' },
        receivable: { count: 1, amountMinor: '700' },
      },
      collections: { count: 1, amountMinor: '300' },
      cases: [],
      escalatedCaseCount: 0,
    });
    // The golden market's only remainder is the merchant's: 634611 − 300000. The returned 100000
    // is not on a statement until the next one takes its reversal (settlement-lifecycle §4).
    const golds = await data(`${SETTLEMENT}/in-flight`, { marketId: golden.marketId });
    expect(golds.statements).toMatchObject({
      payable: { count: 1, amountMinor: '334611' },
      receivable: { count: 0, amountMinor: '0' },
    });
  });

  it('exports audited CSV files with both amount forms', async () => {
    const query = range(golden.marketId, golden.start, golden.end);
    const asOf = { marketId: golden.marketId, asOf: golden.end.toISOString() };
    const csv = async (path: string, q: Record<string, string>) =>
      csvRows(
        (
          await get(path, q)
            .expect(200)
            .expect('content-type', /text\/csv/)
        ).text,
      );

    const movements = await csv(`${REPORTS}/movements.csv`, query);
    expect(movements[0]).toContain('row_type');
    expect(movements.flat()).toContain('4346.11');
    const summary = await csv(`${REPORTS}/income-summary.csv`, query);
    expect(summary.flat()).toEqual(expect.arrayContaining(['247232', '2472.32']));
    const position = await csv(`${REPORTS}/financial-position.csv`, asOf);
    expect(position.flat()).toEqual(expect.arrayContaining(['-178707', '-1787.07']));
    const payoutsCsv = await csv(`${SETTLEMENT}/payouts.csv`, query);
    const [header, ...rows] = payoutsCsv;
    const column = (name: string) => header!.indexOf(name);
    expect(rows.map((r) => r[column('event')]).sort()).toEqual([
      'COLLECTION_CONFIRMED',
      'PAYOUT_FEE',
      'PAYOUT_RETURNED',
      'PAYOUT_SETTLED',
      'PAYOUT_SETTLED',
    ]);
    expect(rows.every((r) => r[column('check_result')] === 'OK')).toBe(true);
    const fee = rows.find((r) => r[column('event')] === 'PAYOUT_FEE')!;
    expect([fee[column('record_id')], fee[column('fee')], fee[column('amount')]]).toEqual([
      golden.payoutId,
      '5.00',
      '0.00',
    ]);

    for (const report of ['movements', 'income-summary', 'financial-position']) {
      const audit = await prisma.auditLog.findFirst({
        where: {
          action: 'accounting.ledger_report_exported',
          metadata: { path: ['report'], equals: report },
        },
        orderBy: { occurredAt: 'desc' },
      });
      expect(audit?.metadata).toMatchObject({ marketId: golden.marketId });
    }
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'settlement.report_exported' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ report: 'payouts', marketId: golden.marketId });
  });

  const DOCUMENTS = '/api/v1/admin/accounting/report-documents';
  interface Paper {
    title: string;
    warnings: string[];
    tables: {
      columns: { key: string; kind: string }[];
      rows: { role: string; cells: (string | null)[] }[];
    }[];
  }
  const paper = async (path: string, query: Record<string, string>, language = 'en') =>
    (await data(path, { ...query, language })).content as Paper;
  /** YER has two decimals: "38703200" is written "387032.00". */
  const written = (minor: string) => {
    const digits = minor.replace('-', '').padStart(3, '0');
    return `${minor.startsWith('-') ? '-' : ''}${digits.slice(0, -2)}.${digits.slice(-2)}`;
  };

  it('prints the figures of the reports, in both languages, and says they are a draft', async () => {
    const query = range(golden.marketId, golden.start, golden.end);
    const at = { marketId: golden.marketId, asOf: golden.end.toISOString() };
    const trial = await data(TRIAL, { ...at, currency: 'YER' });
    for (const language of ['en', 'ar']) {
      const income = await paper(`${DOCUMENTS}/income-summary`, query, language);
      const printed = income.tables.flatMap((t) => t.rows).flatMap((r) => r.cells);
      for (const minor of ['387032', '139800', '247232', '146972']) {
        expect(printed).toContain(written(minor));
      }
      expect(income.warnings.join(' ')).toMatch(language === 'ar' ? /محاسب/ : /accountant/);

      const balance = await paper(`${DOCUMENTS}/trial-balance`, at, language);
      expect(balance.tables[0]!.rows.filter((r) => r.role === 'line')).toHaveLength(
        (trial.accounts as unknown[]).length,
      );
      const total = balance.tables[0]!.rows.at(-1)!;
      expect(total.role).toBe('total');
      const [debit, credit] = total.cells.filter((c) => /\.\d\d$/.test(c ?? ''));
      expect(debit).toBe(credit);
      expect(/[\u0600-\u06ff]/.test(balance.title)).toBe(language === 'ar');
    }
    const statement = await paper(`${DOCUMENTS}/merchant-statement`, {
      ...query,
      partyId: golden.merchant,
    });
    const direct = await data(`${REPORTS}/merchants/${golden.merchant}/statement`, query);
    const closing = JSON.stringify(direct).match(/"closingMinor":"(-?\d+)"/)![1]!;
    expect(statement.tables.flatMap((t) => t.rows.flatMap((r) => r.cells))).toContain(
      written(closing),
    );
    const payouts = await paper(`${SETTLEMENT}/payouts/document`, query);
    expect(payouts.tables.flatMap((t) => t.rows.flatMap((r) => r.cells))).toEqual(
      expect.arrayContaining(['3000.00', '5.00', '1000.00', '217.93']),
    );
  });

  it('keeps every ledger report in three formats, and audits each file', async () => {
    const query = range(golden.marketId, golden.start, golden.end);
    const at = { marketId: golden.marketId, asOf: golden.end.toISOString() };
    const asked: [string, Record<string, string>][] = [
      ['movements', query],
      ['general-ledger', query],
      ['suspense', query],
      ['financial-position', at],
      ['payables', at],
    ];
    for (const [report, q] of asked) {
      for (const format of ['xlsx', 'docx', 'pdf']) {
        const file = await get(`${DOCUMENTS}/${report}/file`, { ...q, language: 'ar', format })
          .buffer()
          .parse((res, done) => {
            const parts: Buffer[] = [];
            res.on('data', (part: Buffer) => parts.push(part));
            res.on('end', () => done(null, Buffer.concat(parts)));
          })
          .expect(200);
        const bytes = file.body as Buffer;
        expect(bytes.toString('latin1', 0, 4)).toBe(format === 'pdf' ? '%PDF' : 'PK\u0003\u0004');
        expect(file.headers['content-disposition']).toMatch(
          new RegExp(`^attachment; filename="wassel-${report}-\\d{4}-\\d\\d-\\d\\d\\.${format}"$`),
        );
      }
      const audits = await prisma.auditLog.findMany({
        where: {
          action: 'accounting.ledger_report_exported',
          metadata: { path: ['report'], equals: report },
        },
        orderBy: { occurredAt: 'desc' },
        take: 3,
      });
      expect(audits.map((a) => (a.metadata as { format?: string }).format).sort()).toEqual([
        'docx',
        'pdf',
        'xlsx',
      ]);
    }
    // A look on screen is not an export; a look at another role's report is refused.
    const before = await prisma.auditLog.count({
      where: { action: 'accounting.ledger_report_exported' },
    });
    await get(`${DOCUMENTS}/movements`, { ...query, language: 'en' }).expect(200);
    expect(
      await prisma.auditLog.count({ where: { action: 'accounting.ledger_report_exported' } }),
    ).toBe(before);
    for (const auth of [ops, support]) {
      await get(`${DOCUMENTS}/movements`, { ...query, language: 'en' }, auth).expect(403);
      await get(
        `${DOCUMENTS}/movements/file`,
        { ...query, language: 'en', format: 'pdf' },
        auth,
      ).expect(403);
    }
    await get(`${DOCUMENTS}/account-statement`, { ...query, language: 'en' }).expect(400);
    await get(`${DOCUMENTS}/nothing`, { ...query, language: 'en' }).expect(400);
  });

  it('names who has an account in the market, so nobody types an id', async () => {
    const accounts = (await data('/api/v1/admin/choices/ledger-accounts', {
      marketId: golden.marketId,
    })) as { code: string; ownerType: string; accounts: number; nameAr: string }[];
    expect(accounts.find((a) => a.code === 'merchant_payable')).toMatchObject({
      ownerType: 'MERCHANT',
      accounts: 2,
      nameAr: expect.stringMatching(/[\u0600-\u06ff]/) as string,
    });
    const parties = await data('/api/v1/admin/choices/ledger-parties', {
      marketId: golden.marketId,
      ownerType: 'MERCHANT',
      code: 'merchant_payable',
    });
    expect((parties.items as { id: string }[]).every((p) => p.id === golden.merchant)).toBe(true);
    await get(
      '/api/v1/admin/choices/ledger-parties',
      { marketId: golden.marketId, ownerType: 'MERCHANT' },
      support,
    ).expect(403);
  });

  it('is for Finance only and validates its input', async () => {
    const query = range(golden.marketId, golden.start, golden.end);
    const paths = [
      `${REPORTS}/movements`,
      `${REPORTS}/income-summary.csv`,
      `${REPORTS}/financial-position`,
      `${SETTLEMENT}/payouts`,
      `${SETTLEMENT}/payouts.csv`,
      `${SETTLEMENT}/in-flight`,
    ];
    for (const path of paths) {
      for (const auth of [ops, support]) {
        const q: Record<string, string> = path.endsWith('financial-position')
          ? { marketId: golden.marketId, asOf: golden.end.toISOString() }
          : path.endsWith('in-flight')
            ? { marketId: golden.marketId }
            : query;
        await get(path, q, auth).expect(403);
      }
    }
    const backwards = range(golden.marketId, golden.end, golden.start);
    await get(`${REPORTS}/movements`, backwards).expect(400);
    await get(`${SETTLEMENT}/payouts`, backwards).expect(400);
    await get(`${SETTLEMENT}/payouts`, { ...query, extra: '1' }).expect(400);
    await get(`${SETTLEMENT}/in-flight`, { marketId: randomUUID() }).expect(404);
  });
});
