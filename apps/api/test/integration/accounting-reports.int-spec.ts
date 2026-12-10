import type { TestingModule } from '@nestjs/testing';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { AccountingReportsService } from '../../src/modules/ledger/application/accounting-reports.service.js';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createIntegrationModule } from '../helpers/integration-module.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';

describe('Accounting reports (real PostgreSQL)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let reports: AccountingReportsService;

  beforeAll(async () => {
    moduleRef = await createIntegrationModule(undefined, [LedgerService, AccountingReportsService]);
    prisma = moduleRef.get(PrismaService);
    ledger = moduleRef.get(LedgerService);
    reports = moduleRef.get(AccountingReportsService);
  });
  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  it('isolates markets and currencies; includes reversal in the bounded CSV', async () => {
    const markets = [];
    for (const currencyCode of ['YER', 'USD'] as const) {
      markets.push(
        await prisma.market.create({
          data: {
            code: `accounting-${currencyCode.toLowerCase()}-${randomUUID().replaceAll('-', '')}`,
            name: 'Accounting integration',
            currencyCode,
            countryCode: 'YE',
            cashRoundingMinor: 100n,
          },
        }),
      );
    }
    for (const market of markets) {
      const { debit, credit } = await prisma.$transaction(async (tx) => ({
        debit: await ledger.ensureAccount(tx, {
          code: 'platform_cash',
          ownerType: 'PLATFORM',
          ownerId: null,
          marketId: market.id,
          currency: market.currencyCode,
          normalSide: 'DEBIT',
        }),
        credit: await ledger.ensureAccount(tx, {
          code: 'revenue_commission',
          ownerType: 'PLATFORM',
          ownerId: null,
          marketId: market.id,
          currency: market.currencyCode,
          normalSide: 'CREDIT',
        }),
      }));
      const original = await prisma.$transaction((tx) =>
        ledger.post(tx, {
          kind: 'test.accounting',
          sourceType: 'accounting_test',
          sourceId: randomUUID(),
          marketId: market.id,
          description: '=unsafe memo',
          lines: [
            {
              accountId: debit.id,
              direction: 'DEBIT',
              currency: market.currencyCode,
              amountMinor: 12345n,
            },
            {
              accountId: credit.id,
              direction: 'CREDIT',
              currency: market.currencyCode,
              amountMinor: 12345n,
            },
          ],
        }),
      );
      const beforeReversal = await reports.trialBalance(market.id, market.currencyCode, new Date());
      expect(beforeReversal.balanced).toBe(true);
      expect(beforeReversal.totalDebitMinor).toBe('12345');
      expect((await ledger.balance(debit.id)).balanceMinor).toBe(12345n);
      await prisma.$transaction((tx) =>
        ledger.reverse(tx, { transactionId: original.transactionId, reason: 'correction' }),
      );
      const after = await reports.trialBalance(market.id, market.currencyCode, new Date());
      expect(after.totalDebitMinor).toBe('24690');
      expect(after.totalCreditMinor).toBe('24690');
      expect(after.accounts.find((a) => a.code === 'platform_cash')?.balanceMinor).toBe('0');
      const csv = [];
      for await (const chunk of reports.generalLedgerCsv(
        market.id,
        market.currencyCode,
        new Date(0),
        new Date(Date.now() + 60_000),
      ))
        csv.push(chunk);
      expect(csv).toHaveLength(5);
      expect(csv.join('')).toContain("'=unsafe memo");
      expect(csv.join('')).toContain(market.currencyCode === 'YER' ? '123.45' : '123.45');
      const empty = [];
      for await (const chunk of reports.generalLedgerCsv(
        market.id,
        market.currencyCode,
        new Date(0),
        new Date(1),
      ))
        empty.push(chunk);
      expect(empty).toHaveLength(1);
    }
  });
});

describe('Accounting report API authorization and audit (real PostgreSQL)', () => {
  let app: INestApplication;
  beforeAll(async () => {
    app = await createTestApp();
  });
  afterAll(async () => {
    await app.close();
  });

  it('denies Operations and audits a Finance CSV export', async () => {
    const world = marketplace(app);
    const ops = await world.staff('OPS_ADMIN');
    const finance = await world.staff('FINANCE');
    const { marketId } = await world.geography(ops);
    const query = {
      marketId,
      currency: 'YER',
      from: '2020-01-01T00:00:00.000Z',
      to: '2030-01-01T00:00:00.000Z',
    };
    await world
      .http()
      .get('/api/v1/admin/accounting/trial-balance')
      .set(ops)
      .query({ marketId, currency: 'YER', asOf: query.to })
      .expect(403);
    await world
      .http()
      .get('/api/v1/admin/accounting/general-ledger.csv')
      .set(ops)
      .query(query)
      .expect(403);
    const csv = await world
      .http()
      .get('/api/v1/admin/accounting/general-ledger.csv')
      .set(finance)
      .query(query)
      .expect(200);
    expect(csv.headers['content-type']).toContain('text/csv');
    const audit = await app.get(PrismaService).auditLog.findFirst({
      where: { action: 'accounting.general_ledger_exported', resourceType: 'ledger' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit?.actorId).toBeTruthy();
    expect(audit?.metadata).toMatchObject(query);
  });
});
