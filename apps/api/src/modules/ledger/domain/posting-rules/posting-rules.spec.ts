import fc from 'fast-check';
import { ZodError } from 'zod';
import {
  CASH_DELIVERED_MERCHANT_COURIER,
  CASH_DELIVERED_PLATFORM_COURIER,
  CASH_DISCREPANCY_RESOLVED,
  CASH_HANDOVER_RECEIVED,
  CASH_REMITTANCE_SHORTAGE,
  COURIER_PAYOUT_ACCRUED,
  type CashDeliveredInput,
  type MerchantCourierDeliveredInput,
} from './cash-rules.js';
import {
  additionRuleKey,
  compensationRuleKey,
  COMPENSATION_ACCRUED_COURIER,
  COMPENSATION_ACCRUED_MERCHANT,
  COURIER_ADDITION_ACCRUED_COMPENSATION,
  COURIER_ADDITION_ACCRUED_COST,
  COURIER_ADDITION_ACCRUED_MANUAL,
} from './accrual-rules.js';
import { OFFICE_CASH_RULES } from './office-cash-rules.js';
import { currentVersion, POSTING_RULES, ruleFor, validatePostingRegistry } from './registry.js';
import { SETTLEMENT_NORMALISED_MERCHANT } from './settlement-rules.js';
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

/** Merchant courier snapshot; ρ may exceed the commission, so C + ρ < 0 occurs. */
const merchantCourierInput = fc
  .record({
    b: fc.bigInt({ min: 1n, max: 10n ** 12n }),
    f: amount,
    cFrac: fc.bigInt({ min: 0n, max: 10_000n }),
    dFrac: fc.bigInt({ min: 0n, max: 10_000n }),
    rho: fc.bigInt({ min: -50n, max: 50n }),
    noCommission: fc.boolean(),
  })
  .map(({ b, f, cFrac, dFrac, rho, noCommission }): MerchantCourierDeliveredInput => {
    const c = noCommission ? 0n : (b * cFrac) / 10_000n;
    const dp = ((b + f) * dFrac) / 10_000n;
    const exact = b - dp + f;
    const payable = exact + rho < 0n ? exact : exact + rho;
    return {
      deliveryMode: 'STORE_ONLY',
      merchantId: 'm',
      commissionBaseMinor: b,
      commissionMinor: c,
      platformDiscountMinor: dp,
      deliveryFeeMinor: f,
      serviceFeeMinor: 0n,
      taxMinor: 0n,
      exactPayableMinor: exact,
      cashRoundingMinor: payable - exact,
      payableMinor: payable,
    };
  });

const accrualInput = (owner: string) =>
  fc.record({ [owner]: fc.constant('x'), amountMinor: amount });

/** Each office cash rule (T-SETTLEMENT-008) with inputs of its own shape. */
const officeAmount = fc.bigInt({ min: 1n, max: 10n ** 12n });
const officeCases = OFFICE_CASH_RULES.map((rule): [AnyPostingRule, fc.Arbitrary<unknown>] => {
  const courier = { courierId: fc.constant('c'), amountMinor: officeAmount };
  const place = { place: fc.constantFrom('OFFICE', 'BANK'), amountMinor: officeAmount };
  const shapes: Record<string, fc.Arbitrary<unknown>> = {
    'office.deposit_confirmed': fc
      .record({ bankReceivedMinor: amount, returnedMinor: amount, shortMinor: officeAmount })
      .map((r) => r),
    'office.shortage_employee_debt': fc.record({
      employeeId: fc.constant('e'),
      amountMinor: officeAmount,
    }),
    'office.debt_repaid': fc.record(courier),
    'office.extra_cash_received': fc.record(courier),
    'office.extra_cash_released': fc.record(courier),
    'office.shortage_brought': fc.record({
      source: fc.constantFrom('REMITTANCE', 'COLLECTION'),
      amountMinor: officeAmount,
    }),
    'office.company_transfer_out': fc.record(place),
    'office.company_transfer_in': fc.record(place),
  };
  return [rule, shapes[rule.key] ?? fc.record({ amountMinor: officeAmount })];
});

const propertyCases: [AnyPostingRule, fc.Arbitrary<unknown>][] = [
  [
    ruleFor('refund.liability.item_claim_store', 1)!,
    fc
      .record({
        customerId: fc.constant('c'),
        merchantId: fc.constant('m'),
        merchantDebitMinor: amount,
        commissionMinor: amount,
      })
      .filter((i) => i.merchantDebitMinor + i.commissionMinor > 0n),
  ],
  [
    ruleFor('refund.liability.item_claim_platform', 1)!,
    fc.record({
      customerId: fc.constant('c'),
      amountMinor: fc.bigInt({ min: 1n, max: 10n ** 12n }),
    }),
  ],
  ...officeCases,
  ...(['payout.settled.bank', 'payout.settled.provider', 'payout.settled.cash'] as const).map(
    (key): [AnyPostingRule, fc.Arbitrary<unknown>] => [
      ruleFor(key, 1)!,
      fc.record({
        party: fc.constantFrom('MERCHANT', 'COURIER'),
        partyId: fc.constant('p'),
        allocationsMinor: fc.array(fc.bigInt({ min: 1n, max: 10n ** 12n }), {
          minLength: 1,
          maxLength: 50,
        }),
      }),
    ],
  ),
  ...(['settlement.collection_received.bank', 'settlement.collection_received.cash'] as const).map(
    (key): [AnyPostingRule, fc.Arbitrary<unknown>] => [
      ruleFor(key, 1)!,
      fc.record({
        merchantId: fc.constant('m'),
        amountMinor: fc.bigInt({ min: 1n, max: 10n ** 12n }),
      }),
    ],
  ),
  [
    SETTLEMENT_NORMALISED_MERCHANT as AnyPostingRule,
    fc.record({
      merchantId: fc.constant('m'),
      offsetMinor: fc.bigInt({ min: -(10n ** 12n), max: 10n ** 12n }),
    }),
  ],
  [CASH_DELIVERED_MERCHANT_COURIER as AnyPostingRule, merchantCourierInput],
  [COURIER_ADDITION_ACCRUED_COST as AnyPostingRule, accrualInput('courierId')],
  [COURIER_ADDITION_ACCRUED_COMPENSATION as AnyPostingRule, accrualInput('courierId')],
  [COURIER_ADDITION_ACCRUED_MANUAL as AnyPostingRule, accrualInput('courierId')],
  [COMPENSATION_ACCRUED_MERCHANT as AnyPostingRule, accrualInput('beneficiaryId')],
  [COMPENSATION_ACCRUED_COURIER as AnyPostingRule, accrualInput('beneficiaryId')],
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

describe('merchant courier cash rule (N6, N6′)', () => {
  const ex = CASH_DELIVERED_MERCHANT_COURIER.examples[0]!.input as MerchantCourierDeliveredInput;
  const refused = expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' });
  const lines = (i: Partial<MerchantCourierDeliveredInput>) =>
    CASH_DELIVERED_MERCHANT_COURIER.build({ ...ex, ...i });

  it('N1 and N6 share kind and source, so one collection per payment', () => {
    expect(CASH_DELIVERED_MERCHANT_COURIER.kind).toBe(CASH_DELIVERED_PLATFORM_COURIER.kind);
    expect(CASH_DELIVERED_MERCHANT_COURIER.sourceType).toBe(
      CASH_DELIVERED_PLATFORM_COURIER.sourceType,
    );
    expect(CASH_DELIVERED_MERCHANT_COURIER.key).not.toBe(CASH_DELIVERED_PLATFORM_COURIER.key);
  });

  it('is registered', () => {
    expect(ruleFor('cash.delivery_collected.merchant_courier', 1)).toBe(
      CASH_DELIVERED_MERCHANT_COURIER,
    );
  });

  it('N6: the platform is owed C + ρ and owes Dp (51793 = 51793)', () => {
    const l = lines({});
    expect(sum(l, 'DEBIT')).toBe(51793n);
    expect(l.find((x) => x.code === 'merchant_receivable')!.amountMinor).toBe(36793n);
  });

  it('N6′: a rounding loss reduces the receivable (C − 40)', () => {
    const l = lines({
      deliveryFeeMinor: 79990n,
      exactPayableMinor: 309940n,
      cashRoundingMinor: -40n,
      payableMinor: 309900n,
    });
    expect(l.find((x) => x.code === 'merchant_receivable')!.amountMinor).toBe(36703n);
    expect(sum(l, 'DEBIT')).toBe(51743n);
  });

  it('C + ρ < 0 credits the merchant instead of a negative receivable, merged with Dp', () => {
    const l = lines({
      commissionMinor: 10n,
      cashRoundingMinor: -40n,
      payableMinor: 309910n,
    });
    expect(l.some((x) => x.code === 'merchant_receivable')).toBe(false);
    expect(l.filter((x) => x.code === 'merchant_payable')).toEqual([
      { code: 'merchant_payable', ownerId: 'merchant-1', side: 'CREDIT', amountMinor: 15030n },
    ]);
    expect(sum(l, 'DEBIT')).toBe(sum(l, 'CREDIT'));
  });

  it('refuses a platform-courier mode, fees and an inconsistent snapshot', () => {
    expect(() => lines({ deliveryMode: 'PLATFORM_ONLY' as never })).toThrow(ZodError);
    expect(() => lines({ serviceFeeMinor: 1n })).toThrow(refused);
    expect(() => lines({ payableMinor: 1n })).toThrow(refused);
    expect(() => lines({ commissionMinor: 999999n })).toThrow(refused);
  });
});

describe('accrual rules (N7, N8; D-040)', () => {
  it('classifies failed-delivery pay as compensation and every other addition as cost', () => {
    expect(additionRuleKey('FAILED_DELIVERY')).toBe('courier.addition_accrued.compensation');
    for (const kind of ['WAITING_TIME', 'RETURN_TRIP']) {
      expect(additionRuleKey(kind)).toBe('courier.addition_accrued.cost');
    }
    for (const kind of ['BONUS', 'ADJUSTMENT']) {
      expect(additionRuleKey(kind)).toBe('courier.addition_accrued.manual');
    }
    expect(compensationRuleKey('MERCHANT')).toBe('compensation.accrued.merchant');
    expect(compensationRuleKey('COURIER')).toBe('compensation.accrued.courier');
  });

  it('the variants of one event share kind and source (one posting per row)', () => {
    expect(COURIER_ADDITION_ACCRUED_COST.kind).toBe(COURIER_ADDITION_ACCRUED_COMPENSATION.kind);
    expect(COMPENSATION_ACCRUED_MERCHANT.sourceType).toBe(COMPENSATION_ACCRUED_COURIER.sourceType);
    expect(ruleFor('courier.addition_accrued.cost', 1)).toBe(COURIER_ADDITION_ACCRUED_COST);
  });

  it('zero posts nothing and a negative amount is refused', () => {
    expect(COURIER_ADDITION_ACCRUED_COST.build({ courierId: 'c', amountMinor: 0n })).toEqual([]);
    expect(() =>
      COMPENSATION_ACCRUED_MERCHANT.build({ beneficiaryId: 'm', amountMinor: -1n }),
    ).toThrow(expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' }));
  });
});
