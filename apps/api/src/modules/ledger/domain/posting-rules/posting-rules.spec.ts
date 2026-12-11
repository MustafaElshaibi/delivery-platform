import fc from 'fast-check';
import { ZodError } from 'zod';
import {
  CASH_DELIVERED_PLATFORM_COURIER,
  CASH_DISCREPANCY_RESOLVED,
  CASH_HANDOVER_RECEIVED,
  CASH_REMITTANCE_SHORTAGE,
  COURIER_PAYOUT_ACCRUED,
  type CashDeliveredInput,
} from './cash-rules.js';
import { currentVersion, POSTING_RULES, ruleFor, validatePostingRegistry } from './registry.js';
import { defineRule, type AnyPostingRule, type RuleLine } from './rule.js';
import { lineProblems, registryProblems } from './validate.js';
import { z } from 'zod';
import { listPostingRules } from '../../application/posting-rules-listing.js';

const base = COURIER_PAYOUT_ACCRUED as unknown as Record<string, unknown>;
const sum = (lines: readonly RuleLine[], side: 'DEBIT' | 'CREDIT') =>
  lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountMinor, 0n);

describe('registry (ADR-0038)', () => {
  it('the shipped registry is valid, every example golden', () => {
    expect(registryProblems(POSTING_RULES)).toEqual([]);
    expect(() => validatePostingRegistry()).not.toThrow();
  });

  it('looks rules up by key and version', () => {
    expect(ruleFor('courier.payout_accrued', 1)).toBe(COURIER_PAYOUT_ACCRUED);
    expect(ruleFor('courier.payout_accrued', 2)).toBeUndefined();
    expect(currentVersion('cash.handover_received')).toBe(CASH_HANDOVER_RECEIVED);
    expect(currentVersion('nope')).toBeUndefined();
  });

  it('is frozen', () => {
    expect(Object.isFrozen(POSTING_RULES)).toBe(true);
    expect(Object.isFrozen(CASH_HANDOVER_RECEIVED)).toBe(true);
  });

  const broken = (patch: Partial<Parameters<typeof defineRule>[0]>): AnyPostingRule =>
    defineRule({ ...base, ...patch } as never) as AnyPostingRule;

  it('startup validation fails on a deliberately broken registry', () => {
    const wrongLine = broken({
      build: ({ courierId }: { courierId: string }) => [
        { code: 'expense_courier_cost', ownerId: null, side: 'DEBIT', amountMinor: 1n },
        { code: 'courier_payable', ownerId: courierId, side: 'CREDIT', amountMinor: 2n },
      ],
    } as never);
    expect(() => validatePostingRegistry([wrongLine])).toThrow(/does not|differs|≠/);
    expect(() => validatePostingRegistry([COURIER_PAYOUT_ACCRUED, COURIER_PAYOUT_ACCRUED])).toThrow(
      /duplicate/,
    );
    expect(registryProblems([broken({ accounts: ['nonexistent' as never] })]).join()).toMatch(
      /not in the chart/,
    );
    expect(registryProblems([broken({ examples: [] })]).join()).toMatch(/no golden example/);
    const otherSource = broken({ key: 'x.other', sourceType: 'something_else' });
    expect(registryProblems([COURIER_PAYOUT_ACCRUED, otherSource]).join()).toMatch(
      /maps to source types/,
    );
    const platformOwned = broken({
      build: () => [
        { code: 'expense_courier_cost', ownerId: 'x', side: 'DEBIT', amountMinor: 5n },
        { code: 'courier_payable', ownerId: 'c', side: 'CREDIT', amountMinor: 5n },
      ],
    } as never);
    expect(
      lineProblems('t', platformOwned.build({ courierId: 'c', payoutMinor: 1n }), platformOwned),
    ).toEqual([expect.stringMatching(/cannot have an owner/)]);
    const approvedNoRef = broken({
      review: { status: 'ACCOUNTING_APPROVED', ref: ' ', date: 'd' },
    });
    expect(registryProblems([approvedNoRef]).join()).toMatch(/approval reference/);
  });

  it('a changed output for an existing version fails its frozen example', () => {
    const changed = broken({
      build: ({ courierId, payoutMinor }: { courierId: string; payoutMinor: bigint }) => [
        {
          code: 'expense_courier_cost',
          ownerId: null,
          side: 'DEBIT',
          amountMinor: payoutMinor + 1n,
        },
        {
          code: 'courier_payable',
          ownerId: courierId,
          side: 'CREDIT',
          amountMinor: payoutMinor + 1n,
        },
      ],
    } as never);
    expect(registryProblems([changed]).join()).toMatch(/differs from the frozen lines/);
  });

  it('build rejects a non-bigint amount', () => {
    expect(() => COURIER_PAYOUT_ACCRUED.build({ courierId: 'c', payoutMinor: 5 })).toThrow(
      ZodError,
    );
    expect(() =>
      COURIER_PAYOUT_ACCRUED.build({ courierId: 'c', payoutMinor: 5n, extra: 1 }),
    ).toThrow(ZodError);
  });

  it('lists the rules with rendered examples', () => {
    const listing = listPostingRules();
    expect(listing).toHaveLength(POSTING_RULES.length);
    const pay = listing.find((r) => r.key === 'courier.payout_accrued')!;
    expect(pay).toMatchObject({ version: 1, current: true, review: { status: 'DEVELOPMENT' } });
    expect(pay.examples[0]!.lines[0]).toMatchObject({ amountMinor: '60000', amount: '600.00' });
    const tiny = defineRule({
      ...base,
      version: 2,
      input: z.object({}),
    } as never) as AnyPostingRule;
    expect(listPostingRules([COURIER_PAYOUT_ACCRUED, tiny]).map((r) => r.current)).toEqual([
      false,
      true,
    ]);
  });
});

describe('fail closed (cash delivered v1)', () => {
  const ex = CASH_DELIVERED_PLATFORM_COURIER.examples[0]!.input as CashDeliveredInput;
  const refused = expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' });
  it('refuses what the rules do not cover', () => {
    const b = (i: Partial<CashDeliveredInput>) => () =>
      CASH_DELIVERED_PLATFORM_COURIER.build({ ...ex, ...i });
    expect(b({ deliveryMode: 'STORE_ONLY' })).toThrow(refused);
    expect(b({ serviceFeeMinor: 100n, exactPayableMinor: 310050n })).toThrow(refused);
    expect(b({ payableMinor: 310100n })).toThrow(refused);
    expect(b({ commissionMinor: 300000n })).toThrow(refused);
    expect(() => COURIER_PAYOUT_ACCRUED.build({ courierId: 'c', payoutMinor: -1n })).toThrow(
      refused,
    );
    expect(() =>
      CASH_DISCREPANCY_RESOLVED.build({
        source: 'COLLECTION',
        resolution: 'WRITE_OFF',
        courierId: 'c',
        shortageMinor: 0n,
      }),
    ).toThrow(refused);
  });
  it('zero pay or zero handover posts nothing', () => {
    expect(COURIER_PAYOUT_ACCRUED.build({ courierId: 'c', payoutMinor: 0n })).toEqual([]);
    expect(CASH_HANDOVER_RECEIVED.build({ courierId: 'c', amountMinor: 0n })).toEqual([]);
  });
});

// D-003a bound for a single amount: well inside BIGINT.
const amount = fc.bigInt({ min: 0n, max: 10n ** 12n });
const deliveredInput = fc
  .record({
    b: fc.bigInt({ min: 1n, max: 10n ** 12n }),
    f: amount,
    cFrac: fc.bigInt({ min: 0n, max: 10_000n }),
    dFrac: fc.bigInt({ min: 0n, max: 10_000n }),
    rho: fc.bigInt({ min: -50n, max: 50n }),
    kFrac: fc.bigInt({ min: 0n, max: 20_000n }),
  })
  .map(({ b, f, cFrac, dFrac, rho, kFrac }): CashDeliveredInput => {
    const c = (b * cFrac) / 10_000n;
    const dp = ((b + f) * dFrac) / 10_000n;
    const exact = b - dp + f;
    const payable = exact + rho < 0n ? exact : exact + rho;
    return {
      deliveryMode: 'PLATFORM_ONLY',
      merchantId: 'm',
      courierId: 'c',
      commissionBaseMinor: b,
      commissionMinor: c,
      platformDiscountMinor: dp,
      deliveryFeeMinor: f,
      serviceFeeMinor: 0n,
      taxMinor: 0n,
      exactPayableMinor: exact,
      cashRoundingMinor: payable - exact,
      payableMinor: payable,
      collectedMinor: (payable * kFrac) / 10_000n,
    };
  });

const propertyCases: [AnyPostingRule, fc.Arbitrary<unknown>][] = [
  [CASH_DELIVERED_PLATFORM_COURIER as AnyPostingRule, deliveredInput],
  [
    COURIER_PAYOUT_ACCRUED as AnyPostingRule,
    fc.record({ courierId: fc.constant('c'), payoutMinor: amount }),
  ],
  [
    CASH_HANDOVER_RECEIVED as AnyPostingRule,
    fc.record({ courierId: fc.constant('c'), amountMinor: amount }),
  ],
  [
    CASH_REMITTANCE_SHORTAGE as AnyPostingRule,
    fc.record({ courierId: fc.constant('c'), shortageMinor: amount }),
  ],
  [
    CASH_DISCREPANCY_RESOLVED as AnyPostingRule,
    fc.record({
      source: fc.constantFrom('COLLECTION', 'REMITTANCE'),
      resolution: fc.constantFrom('COURIER_RESPONSIBLE', 'WRITE_OFF'),
      courierId: fc.constant('c'),
      shortageMinor: fc.bigInt({ min: 1n, max: 10n ** 12n }),
    }),
  ],
];

describe.each(propertyCases)('properties of $key', (rule, arb) => {
  it('is balanced, positive, declared-accounts only and deterministic (1000 inputs)', () => {
    fc.assert(
      fc.property(arb, (input) => {
        const lines = rule.build(input);
        expect(lineProblems(rule.key, lines, rule)).toEqual([]);
        expect(sum(lines, 'DEBIT')).toBe(sum(lines, 'CREDIT'));
        expect(lines.every((l) => typeof l.amountMinor === 'bigint' && l.amountMinor > 0n)).toBe(
          true,
        );
        expect(rule.build(input)).toEqual(lines);
      }),
      { numRuns: 1000 },
    );
  });
});
