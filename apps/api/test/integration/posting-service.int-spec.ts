import type { TestingModule } from '@nestjs/testing';
import { randomInt, randomUUID } from 'node:crypto';
import { z } from 'zod';
import {
  LedgerService,
  POSTING_RULES,
  PostingService,
  type PostingRuleGate,
} from '../../src/modules/ledger/ledger.public.js';
import {
  defineRule,
  type AnyPostingRule,
} from '../../src/modules/ledger/domain/posting-rules/rule.js';
import { COURIER_PAYOUT_ACCRUED } from '../../src/modules/ledger/domain/posting-rules/cash-rules.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createIntegrationModule } from '../helpers/integration-module.js';

/**
 * T-SETTLEMENT-002 R1 (ADR-0038): PostingService posts through the registry, writes the rule
 * columns, replays with the stored version and refuses conflicts. Ledger rows are immutable, so
 * every test uses fresh ids.
 */
describe('PostingService (real PostgreSQL, runtime role)', () => {
  let moduleRef: TestingModule;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let service: PostingService;
  let marketId: string;
  const run = String(randomInt(0, 1e9));

  beforeAll(async () => {
    moduleRef = await createIntegrationModule(undefined, [LedgerService, PostingService]);
    prisma = moduleRef.get(PrismaService);
    ledger = moduleRef.get(LedgerService);
    service = moduleRef.get(PostingService);
    const market = await prisma.market.create({
      data: {
        code: `posting-${run}`,
        name: 'Posting test',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: 100n,
      },
    });
    marketId = market.id;
  });

  afterAll(async () => {
    await moduleRef.close();
    await prisma.$disconnect();
  });

  const pay = (courierId: string, payoutMinor: bigint) => ({ courierId, payoutMinor });
  const record = (svc: PostingService, sourceId: string, input: unknown, currency = 'YER') =>
    prisma.$transaction((tx) =>
      svc.record(tx, { rule: 'courier.payout_accrued', sourceId, marketId, currency, input }),
    );
  const stored = (sourceId: string) =>
    prisma.ledgerTransaction.findFirstOrThrow({
      where: { sourceType: 'delivery_assignment', sourceId, kind: 'courier.payout_accrued' },
    });

  /** Version 2 of the courier pay rule: a hypothetical change that doubles the amount. */
  const v2 = defineRule({
    ...(COURIER_PAYOUT_ACCRUED as unknown as Record<string, unknown>),
    version: 2,
    input: z.strictObject({ courierId: z.string(), payoutMinor: z.bigint() }),
    build: ({ courierId, payoutMinor }: { courierId: string; payoutMinor: bigint }) => [
      { code: 'expense_courier_cost', ownerId: null, side: 'DEBIT', amountMinor: payoutMinor * 2n },
      {
        code: 'courier_payable',
        ownerId: courierId,
        side: 'CREDIT',
        amountMinor: payoutMinor * 2n,
      },
    ],
    examples: [
      {
        name: 'v2 doubles',
        input: { courierId: 'c', payoutMinor: 1n },
        currencyExponent: 2,
        lines: [
          { code: 'expense_courier_cost', ownerId: null, side: 'DEBIT', amountMinor: 2n },
          { code: 'courier_payable', ownerId: 'c', side: 'CREDIT', amountMinor: 2n },
        ],
      },
    ],
  } as never) as AnyPostingRule;

  it('posts through the registry and writes the rule columns', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    const result = await record(service, source, pay(courier, 60000n));
    expect(result).toMatchObject({ replayed: false });
    const row = await stored(source);
    expect(row).toMatchObject({ ruleKey: 'courier.payout_accrued', ruleVersion: 1 });
    expect(row.kind).toBe('courier.payout_accrued');
    const view = await ledger.getTransaction(row.id);
    expect(view?.lines.map((l) => l.amountMinor)).toEqual([60000n, 60000n]);
    expect(view).toMatchObject({ ruleKey: 'courier.payout_accrued', ruleVersion: 1 });
  });

  it('replays the same input without a second posting', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    const first = await record(service, source, pay(courier, 100n));
    const again = await record(service, source, pay(courier, 100n));
    expect(again).toEqual({ transactionId: first!.transactionId, replayed: true });
  });

  it('a different input under the same key is a conflict', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    await record(service, source, pay(courier, 100n));
    await expect(record(service, source, pay(courier, 101n))).rejects.toMatchObject({
      code: 'LEDGER_POSTING_CONFLICT',
    });
  });

  it('a replay after a version bump uses the stored version', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    const before = new PostingService(ledger, POSTING_RULES);
    const after = new PostingService(ledger, [...POSTING_RULES, v2]);
    expect(() => after.onModuleInit()).not.toThrow();

    const first = await record(before, source, pay(courier, 500n));
    const replay = await record(after, source, pay(courier, 500n));
    expect(replay).toEqual({ transactionId: first!.transactionId, replayed: true });
    expect((await stored(source)).ruleVersion).toBe(1);

    // A first posting under the new registry gets version 2.
    const fresh = randomUUID();
    await record(after, fresh, pay(courier, 500n));
    expect(await stored(fresh)).toMatchObject({ ruleVersion: 2 });
    const view = await ledger.getTransaction((await stored(fresh)).id);
    expect(view?.lines[0]?.amountMinor).toBe(1000n);
  });

  it('a historical posting without rule columns replays with version 1', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    const registry = new PostingService(ledger, [...POSTING_RULES, v2]);
    await prisma.$transaction(async (tx) => {
      const spec = (code: 'expense_courier_cost' | 'courier_payable') => ({
        code,
        ownerType: code === 'courier_payable' ? ('COURIER' as const) : ('PLATFORM' as const),
        ownerId: code === 'courier_payable' ? courier : null,
        currency: 'YER',
        marketId,
        normalSide: code === 'courier_payable' ? ('CREDIT' as const) : ('DEBIT' as const),
      });
      const dr = await ledger.ensureAccount(tx, spec('expense_courier_cost'));
      const cr = await ledger.ensureAccount(tx, spec('courier_payable'));
      await ledger.post(tx, {
        kind: 'courier.payout_accrued',
        sourceType: 'delivery_assignment',
        sourceId: source,
        marketId,
        lines: [
          { accountId: dr.id, direction: 'DEBIT', amountMinor: 70n, currency: 'YER' },
          { accountId: cr.id, direction: 'CREDIT', amountMinor: 70n, currency: 'YER' },
        ],
      });
    });
    const replay = await record(registry, source, pay(courier, 70n));
    expect(replay?.replayed).toBe(true);
    expect(await stored(source)).toMatchObject({ ruleKey: null, ruleVersion: null });
  });

  it('another rule of the same kind cannot post for the same source', async () => {
    const source = randomUUID();
    const courier = randomUUID();
    const alt = defineRule({
      ...(COURIER_PAYOUT_ACCRUED as unknown as Record<string, unknown>),
      key: 'courier.payout_accrued.alt',
    } as never) as AnyPostingRule;
    const both = new PostingService(ledger, [...POSTING_RULES, alt]);
    await record(both, source, pay(courier, 5n));
    await expect(
      prisma.$transaction((tx) =>
        both.record(tx, {
          rule: 'courier.payout_accrued.alt',
          sourceId: source,
          marketId,
          currency: 'YER',
          input: pay(courier, 5n),
        }),
      ),
    ).rejects.toMatchObject({ code: 'LEDGER_POSTING_CONFLICT' });
  });

  it('refuses a currency that differs from the market, an unknown rule and bad input', async () => {
    const courier = randomUUID();
    await expect(record(service, randomUUID(), pay(courier, 5n), 'USD')).rejects.toMatchObject({
      code: 'LEDGER_CURRENCY_MISMATCH',
    });
    await expect(
      prisma.$transaction((tx) =>
        service.record(tx, {
          rule: 'no.such.rule',
          sourceId: randomUUID(),
          marketId,
          currency: 'YER',
          input: {},
        }),
      ),
    ).rejects.toMatchObject({ code: 'POSTING_RULE_UNKNOWN' });
    await expect(
      record(service, randomUUID(), { courierId: courier, payoutMinor: 5 }),
    ).rejects.toMatchObject({ code: 'POSTING_RULE_INPUT_INVALID' });
  });

  it('posts nothing for a rule that yields no lines', async () => {
    expect(await record(service, randomUUID(), pay(randomUUID(), 0n))).toBeNull();
  });

  it('the production gate can refuse a rule', async () => {
    const gate: PostingRuleGate = { allows: () => false };
    const gated = new PostingService(ledger, POSTING_RULES, gate);
    await expect(record(gated, randomUUID(), pay(randomUUID(), 5n))).rejects.toMatchObject({
      code: 'POSTING_RULE_NOT_APPROVED',
    });
  });

  it('the database rejects a rule key without a version', async () => {
    await expect(
      prisma.$executeRaw`INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id, rule_key)
        VALUES (${randomUUID()}::uuid, 'x.y', 'z', ${randomUUID()}, ${marketId}::uuid, 'only.key')`,
    ).rejects.toThrow(/ledger_transactions_rule_chk/);
  });
  describe('N1 and N6 share one collection per payment (R2)', () => {
    const merchant = randomUUID();
    const courier = randomUUID();
    const platform = {
      deliveryMode: 'PLATFORM_ONLY',
      merchantId: merchant,
      courierId: courier,
      commissionBaseMinor: 244950n,
      commissionMinor: 36743n,
      platformDiscountMinor: 15000n,
      deliveryFeeMinor: 80000n,
      serviceFeeMinor: 0n,
      taxMinor: 0n,
      exactPayableMinor: 309950n,
      cashRoundingMinor: 50n,
      payableMinor: 310000n,
      collectedMinor: 310000n,
    };
    const { courierId: _c, collectedMinor: _k, ...rest } = platform;
    const merchantCourier = { ...rest, deliveryMode: 'STORE_ONLY' };
    const post = (rule: string, sourceId: string, input: unknown) =>
      prisma.$transaction((tx) =>
        service.record(tx, { rule, sourceId, marketId, currency: 'YER', input }),
      );

    it('a second collection for one payment conflicts, whichever rule posted first', async () => {
      const source = randomUUID();
      await post('cash.delivery_collected.platform_courier', source, platform);
      await expect(
        post('cash.delivery_collected.merchant_courier', source, merchantCourier),
      ).rejects.toMatchObject({ code: 'LEDGER_POSTING_CONFLICT' });

      const other = randomUUID();
      const first = await post('cash.delivery_collected.merchant_courier', other, merchantCourier);
      expect(first).toMatchObject({ replayed: false });
      await expect(
        post('cash.delivery_collected.platform_courier', other, platform),
      ).rejects.toMatchObject({ code: 'LEDGER_POSTING_CONFLICT' });
      // The same rule replays.
      expect(
        await post('cash.delivery_collected.merchant_courier', other, merchantCourier),
      ).toMatchObject({ replayed: true });
    });

    it('N6 posts the receivable and the discount payable with the rule columns', async () => {
      const source = randomUUID();
      await post('cash.delivery_collected.merchant_courier', source, merchantCourier);
      const row = await prisma.ledgerTransaction.findFirstOrThrow({
        where: { sourceType: 'payment', sourceId: source },
        include: { entries: { include: { account: true } } },
      });
      expect(row).toMatchObject({
        ruleKey: 'cash.delivery_collected.merchant_courier',
        ruleVersion: 1,
      });
      const byCode = Object.fromEntries(
        row.entries.map((e) => [`${e.account.code}:${e.direction}`, e.amountMinor]),
      );
      expect(byCode).toEqual({
        'merchant_receivable:DEBIT': 36793n,
        'expense_platform_discount:DEBIT': 15000n,
        'revenue_commission:CREDIT': 36743n,
        'merchant_payable:CREDIT': 15000n,
        'cash_rounding_result:CREDIT': 50n,
      });
    });
  });
});
