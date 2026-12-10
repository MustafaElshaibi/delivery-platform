import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

const BASE = '/api/v1/admin/accounting/ledger-reports';
const BIG = 9_007_199_254_740_993n; // 2^53 + 1
const dayAgo = new Date(Date.now() - 86_400_000).toISOString();
const sleep = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

function csvRows(text: string): string[][] {
  return text
    .split('\r\n')
    .filter((line) => line.length > 0)
    .map((line) => [...line.matchAll(/"((?:[^"]|"")*)"/g)].map((m) => m[1]!.replaceAll('""', '"')));
}

describe('Ledger reports (real PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let finance: Auth;
  let ops: Auth;
  const world = () => marketplace(app);
  const get = (path: string, auth: Auth = finance) =>
    world().http().get(`${BASE}${path}`).set(auth);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
    finance = await world().staff('FINANCE');
    ops = await world().staff('OPS_ADMIN');
  });
  afterAll(async () => {
    await app.close();
  });

  const market = (currencyCode: 'YER' | 'USD') =>
    prisma.market.create({
      data: {
        code: `lr-${currencyCode.toLowerCase()}-${randomUUID().replaceAll('-', '')}`,
        name: 'Ledger reports integration',
        currencyCode,
        countryCode: 'YE',
        cashRoundingMinor: 100n,
      },
    });

  type Side = 'DEBIT' | 'CREDIT';
  const account = (
    marketId: string,
    currency: string,
    code: string,
    ownerType: 'PLATFORM' | 'MERCHANT' | 'COURIER' | 'CUSTOMER',
    ownerId: string | null,
    normalSide: Side,
  ) =>
    prisma.$transaction((tx) =>
      ledger.ensureAccount(tx, { code, ownerType, ownerId, marketId, currency, normalSide }),
    );

  /** Posts debit one account, credit another, in the caller's DB transaction when given. */
  const post = (
    marketId: string,
    currency: string,
    debitId: string,
    creditId: string,
    amountMinor: bigint,
    description = 'posting',
    tx?: Parameters<LedgerService['post']>[0],
  ) => {
    const input = {
      kind: 'test.report',
      sourceType: 'ledger_report_test',
      sourceId: randomUUID(),
      marketId,
      description,
      lines: [
        { accountId: debitId, direction: 'DEBIT' as const, currency, amountMinor },
        { accountId: creditId, direction: 'CREDIT' as const, currency, amountMinor },
      ],
    };
    return tx ? ledger.post(tx, input) : prisma.$transaction((t) => ledger.post(t, input));
  };

  it('statement: opening + movements = closing = trial balance; keyset paging is exact', async () => {
    const m = await market('YER');
    const merchantId = randomUUID();
    const cash = await account(m.id, 'YER', 'platform_cash', 'PLATFORM', null, 'DEBIT');
    const payable = await account(
      m.id,
      'YER',
      'merchant_payable',
      'MERCHANT',
      merchantId,
      'CREDIT',
    );
    await post(m.id, 'YER', cash.id, payable.id, 1000n);
    await sleep(15);
    await post(m.id, 'YER', cash.id, payable.id, 250n);
    await sleep(15);
    const from = new Date();
    await sleep(15);
    // One ledger transaction with five credit lines to the same account: all five entries share
    // one occurrence time (identical timestamps), so keyset paging must order by entry id.
    await prisma.$transaction((tx) =>
      ledger.post(tx, {
        kind: 'test.report',
        sourceType: 'ledger_report_test',
        sourceId: randomUUID(),
        marketId: m.id,
        description: 'same-time group',
        lines: [
          { accountId: cash.id, direction: 'DEBIT', currency: 'YER', amountMinor: 1500n },
          ...[100n, 200n, 300n, 400n, 500n].map((amountMinor) => ({
            accountId: payable.id,
            direction: 'CREDIT' as const,
            currency: 'YER',
            amountMinor,
          })),
        ],
      }),
    );
    await sleep(15);
    // One debit that reduces the payable.
    await post(m.id, 'YER', payable.id, cash.id, 50n, '=formula memo');
    const to = new Date(Date.now() + 1000);
    const query = {
      marketId: m.id,
      currency: 'YER',
      from: from.toISOString(),
      to: to.toISOString(),
      accountId: payable.id,
    };

    const first = await get('/account-statement')
      .query({ ...query, limit: 2 })
      .expect(200);
    const head = first.body.data;
    expect(head.account.openingMinor).toBe('1250');
    expect(head.account.periodCreditMinor).toBe('1500');
    expect(head.account.periodDebitMinor).toBe('50');
    expect(head.account.closingMinor).toBe('2700');
    expect(head.exponent).toBe(2);

    const seen: string[] = [];
    let cursor: string | null = null;
    for (let guard = 0; guard < 10; guard++) {
      const res: { body: { data: unknown } } = await get('/account-statement')
        .query({ ...query, limit: 2, ...(cursor ? { cursor } : {}) })
        .expect(200);
      const body = res.body.data as { entries: { entryId: string }[]; nextCursor: string | null };
      for (const e of body.entries) seen.push(e.entryId);
      cursor = body.nextCursor;
      if (!cursor) break;
    }
    expect(seen).toHaveLength(6);
    expect(new Set(seen).size).toBe(6);
    const all = await get('/account-statement').query(query).expect(200);
    // The five same-transaction postings really share one occurrence time, so keyset paging with
    // limit 2 crosses page boundaries inside a group of identical timestamps.
    const times = (all.body.data.entries as { occurredAt: string }[]).map((e) => e.occurredAt);
    expect(times.filter((t) => t === times[1]).length).toBeGreaterThanOrEqual(5);
    expect(all.body.data.entries.map((e: { entryId: string }) => e.entryId)).toEqual(seen);
    const lines = all.body.data.entries as {
      debitMinor: string;
      creditMinor: string;
      runningBalanceMinor: string;
    }[];
    let running = 1250n;
    for (const line of lines) {
      running += BigInt(line.creditMinor) - BigInt(line.debitMinor);
      expect(line.runningBalanceMinor).toBe(running.toString());
    }
    expect(running).toBe(2700n);

    const trial = await world()
      .http()
      .get('/api/v1/admin/accounting/trial-balance')
      .set(finance)
      .query({ marketId: m.id, currency: 'YER', asOf: to.toISOString() })
      .expect(200);
    const row = trial.body.data.accounts.find(
      (a: { code: string; ownerId: string | null }) =>
        a.code === 'merchant_payable' && a.ownerId === merchantId,
    );
    expect(head.account.closingMinor).toBe(row.balanceMinor);

    // By chart code and owner instead of id.
    const byCode = await get('/account-statement')
      .query({
        marketId: m.id,
        from: query.from,
        to: query.to,
        code: 'merchant_payable',
        ownerId: merchantId,
      })
      .expect(200);
    expect(byCode.body.data.account.accountId).toBe(payable.id);

    // CSV matches the API totals, is injection-safe and audited.
    const csv = await get('/account-statement.csv').query(query).expect(200);
    const rows = csvRows(csv.text);
    const entryRows = rows.filter((r) => r[0] === 'ENTRY');
    expect(entryRows).toHaveLength(6);
    const closing = rows.find((r) => r[0] === 'CLOSING')!;
    expect(closing[13]).toBe('1500'); // credit_minor column
    expect(closing[11]).toBe('50'); // debit_minor column
    expect(closing[15]).toBe('2700');
    expect(closing[16]).toBe('27.00');
    expect(rows.find((r) => r[0] === 'OPENING')![15]).toBe('1250');
    expect(csv.text).toContain("'=formula memo");
    const audit = await prisma.auditLog.findFirst({
      where: { action: 'accounting.ledger_report_exported' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ report: 'account-statement', marketId: m.id });
  });

  it('never mixes markets or currencies', async () => {
    const yer = await market('YER');
    const usd = await market('USD');
    const merchantId = randomUUID();
    const ids: Record<string, { cash: string; payable: string }> = {};
    for (const [m, amount] of [
      [yer, 111n],
      [usd, 999n],
    ] as const) {
      const cash = await account(m.id, m.currencyCode, 'platform_cash', 'PLATFORM', null, 'DEBIT');
      const payable = await account(
        m.id,
        m.currencyCode,
        'merchant_payable',
        'MERCHANT',
        merchantId,
        'CREDIT',
      );
      await post(m.id, m.currencyCode, cash.id, payable.id, amount);
      ids[m.id] = { cash: cash.id, payable: payable.id };
    }
    const range = {
      from: dayAgo,
      to: new Date(Date.now() + 5000).toISOString(),
    };
    const a = await get(`/merchants/${merchantId}/statement`)
      .query({ marketId: yer.id, ...range })
      .expect(200);
    const b = await get(`/merchants/${merchantId}/statement`)
      .query({ marketId: usd.id, currency: 'USD', ...range })
      .expect(200);
    expect(a.body.data.currency).toBe('YER');
    expect(a.body.data.accounts).toHaveLength(1);
    expect(a.body.data.accounts[0].closingMinor).toBe('111');
    expect(a.body.data.netPositionMinor).toBe('-111'); // platform owes the merchant
    expect(b.body.data.currency).toBe('USD');
    expect(b.body.data.accounts[0].closingMinor).toBe('999');
    // Wrong currency for the market, or an account of another market, is not found.
    await get('/account-statement')
      .query({ marketId: yer.id, currency: 'USD', accountId: ids[yer.id]!.payable, ...range })
      .expect(404);
    await get('/account-statement')
      .query({ marketId: yer.id, accountId: ids[usd.id]!.payable, ...range })
      .expect(404);
    const csv = await get(`/merchants/${merchantId}/statement.csv`)
      .query({ marketId: usd.id, ...range })
      .expect(200);
    const rows = csvRows(csv.text);
    expect(rows.find((r) => r[0] === 'NET_POSITION')![10]).toBe('-999');
    expect(rows.filter((r) => r[0] === 'ACCOUNT')).toHaveLength(1);
  });

  it('keeps amounts above 2^53 exact end to end', async () => {
    const m = await market('YER');
    const courierId = randomUUID();
    const cash = await account(m.id, 'YER', 'platform_cash', 'PLATFORM', null, 'DEBIT');
    const custody = await account(
      m.id,
      'YER',
      'courier_cash_in_hand',
      'COURIER',
      courierId,
      'DEBIT',
    );
    await post(m.id, 'YER', custody.id, cash.id, BIG);
    await post(m.id, 'YER', custody.id, cash.id, BIG);
    const range = {
      from: dayAgo,
      to: new Date(Date.now() + 5000).toISOString(),
    };
    const st = await get('/account-statement')
      .query({ marketId: m.id, accountId: custody.id, ...range })
      .expect(200);
    expect(st.body.data.account.closingMinor).toBe((BIG * 2n).toString());
    expect(st.body.data.entries.at(-1).runningBalanceMinor).toBe((BIG * 2n).toString());
    const csv = await get('/account-statement.csv')
      .query({ marketId: m.id, accountId: custody.id, ...range })
      .expect(200);
    expect(csvRows(csv.text).find((r) => r[0] === 'CLOSING')![15]).toBe((BIG * 2n).toString());
    expect(csvRows(csv.text).find((r) => r[0] === 'CLOSING')![16]).toBe('180143985094819.86');
  });

  it('custody, receivables and payables: as-of balances, non-zero by default, exact paging', async () => {
    const m = await market('YER');
    const cash = await account(m.id, 'YER', 'platform_cash', 'PLATFORM', null, 'DEBIT');
    const couriers = [randomUUID(), randomUUID(), randomUUID()];
    const custody: string[] = [];
    for (const id of couriers)
      custody.push((await account(m.id, 'YER', 'courier_cash_in_hand', 'COURIER', id, 'DEBIT')).id);
    await post(m.id, 'YER', custody[0]!, cash.id, 500n);
    await post(m.id, 'YER', custody[1]!, cash.id, 700n);
    await post(m.id, 'YER', custody[2]!, cash.id, 300n);
    await post(m.id, 'YER', cash.id, custody[2]!, 300n); // back to zero
    const asOf = new Date(Date.now() + 1000).toISOString();

    const nonZero = await get('/balances/custody').query({ marketId: m.id, asOf }).expect(200);
    expect(nonZero.body.data.items).toHaveLength(2);
    expect(nonZero.body.data.totalCount).toBe(2);
    expect(nonZero.body.data.totalBalanceMinor).toBe('1200');
    const withZero = await get('/balances/custody')
      .query({ marketId: m.id, asOf, includeZero: true })
      .expect(200);
    expect(withZero.body.data.items).toHaveLength(3);
    // As of a moment before any posting everything is zero.
    const before = await get('/balances/custody')
      .query({ marketId: m.id, asOf: dayAgo })
      .expect(200);
    expect(before.body.data.items).toHaveLength(0);

    const seen: string[] = [];
    let cursor: string | undefined;
    for (let guard = 0; guard < 5; guard++) {
      const res = await get('/balances/custody')
        .query({ marketId: m.id, asOf, includeZero: true, limit: 1, ...(cursor ? { cursor } : {}) })
        .expect(200);
      seen.push(...res.body.data.items.map((i: { accountId: string }) => i.accountId));
      expect(res.body.data.totalCount).toBe(3); // totals cover the whole filter, not the page
      cursor = res.body.data.nextCursor ?? undefined;
      if (!cursor) break;
    }
    expect([...seen].sort()).toEqual([...custody].sort());

    const csv = await get('/balances/custody/export.csv')
      .query({ marketId: m.id, asOf })
      .expect(200);
    const rows = csvRows(csv.text);
    expect(rows.filter((r) => r[0] === 'ACCOUNT')).toHaveLength(2);
    expect(rows.find((r) => r[0] === 'TOTAL')![8]).toBe(nonZero.body.data.totalBalanceMinor);

    // Receivables (debit normal) and payables (credit normal) by counterparty.
    const merchantId = randomUUID();
    const receivable = await account(
      m.id,
      'YER',
      'merchant_receivable',
      'MERCHANT',
      merchantId,
      'DEBIT',
    );
    const payable = await account(
      m.id,
      'YER',
      'merchant_payable',
      'MERCHANT',
      merchantId,
      'CREDIT',
    );
    await post(m.id, 'YER', receivable.id, cash.id, BIG);
    await post(m.id, 'YER', cash.id, payable.id, 40n);
    const rec = await get('/balances/receivables')
      .query({ marketId: m.id, asOf: new Date(Date.now() + 1000).toISOString() })
      .expect(200);
    expect(rec.body.data.items).toHaveLength(1);
    expect(rec.body.data.items[0].balanceMinor).toBe(BIG.toString());
    const pay = await get('/balances/payables')
      .query({
        marketId: m.id,
        asOf: new Date(Date.now() + 1000).toISOString(),
        ownerId: merchantId,
      })
      .expect(200);
    expect(pay.body.data.totalBalanceMinor).toBe('40');
    await get('/balances/bogus').query({ marketId: m.id, asOf }).expect(400);
  });

  it('suspense report lists accounts and period entries', async () => {
    const m = await market('YER');
    const cash = await account(m.id, 'YER', 'platform_cash', 'PLATFORM', null, 'DEBIT');
    const suspense = await account(
      m.id,
      'YER',
      'cash_collection_suspense',
      'PLATFORM',
      null,
      'DEBIT',
    );
    const loss = await account(m.id, 'YER', 'expense_cash_loss', 'PLATFORM', null, 'DEBIT');
    await post(m.id, 'YER', suspense.id, cash.id, 90n);
    await post(m.id, 'YER', loss.id, suspense.id, 25n);
    const q = {
      marketId: m.id,
      from: dayAgo,
      to: new Date(Date.now() + 5000).toISOString(),
    };
    const res = await get('/suspense').query(q).expect(200);
    const byCode = Object.fromEntries(
      res.body.data.accounts.map((a: { code: string; closingMinor: string }) => [
        a.code,
        a.closingMinor,
      ]),
    );
    expect(byCode).toEqual({ cash_collection_suspense: '65', expense_cash_loss: '25' });
    expect(res.body.data.entries).toHaveLength(3);
    const csv = await get('/suspense.csv').query(q).expect(200);
    expect(csvRows(csv.text).filter((r) => r[0] === 'ENTRY')).toHaveLength(3);
  });

  it('rejects non-finance roles and invalid input', async () => {
    const m = await market('YER');
    const q = { marketId: m.id, from: '2026-01-02T00:00:00.000Z', to: '2026-01-03T00:00:00.000Z' };
    await get('/suspense', ops).query(q).expect(403);
    await get('/suspense.csv', ops).query(q).expect(403);
    await get('/balances/custody', ops).query({ marketId: m.id, asOf: q.to }).expect(403);
    await get(`/couriers/${randomUUID()}/statement`, ops).query(q).expect(403);
    // Date validation.
    await get('/suspense')
      .query({ ...q, from: q.to, to: q.from })
      .expect(400);
    await get('/suspense')
      .query({ ...q, to: '2030-01-03T00:00:00.000Z' })
      .expect(400);
    await get('/suspense')
      .query({ ...q, from: 'not-a-date' })
      .expect(400);
    await get('/suspense')
      .query({ ...q, cursor: 'garbage' })
      .expect(400);
    await get('/suspense')
      .query({ ...q, limit: 100000 })
      .expect(400);
    // Exactly one of accountId and code.
    await get('/account-statement').query(q).expect(400);
    await get('/account-statement')
      .query({ ...q, accountId: randomUUID(), code: 'platform_cash' })
      .expect(400);
    await get('/account-statement')
      .query({ ...q, accountId: randomUUID() })
      .expect(404);
    await get('/suspense')
      .query({ ...q, marketId: randomUUID() })
      .expect(404);
  });
});
