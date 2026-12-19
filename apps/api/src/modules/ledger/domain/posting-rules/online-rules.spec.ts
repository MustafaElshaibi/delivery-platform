import { POSTING_RULES, currentVersion, ruleFor } from './registry.js';
import {
  ONLINE_CAPTURED,
  ONLINE_ORDER_COMPLETED_MERCHANT_COURIER,
  ONLINE_ORDER_COMPLETED_PLATFORM_COURIER,
  ONLINE_PROVIDER_FEE,
  PROVIDER_PAYOUT_SETTLED,
} from './online-rules.js';
import { linesText, registryProblems } from './validate.js';
import type { RuleLine } from './rule.js';

const total = (lines: readonly RuleLine[], side: 'DEBIT' | 'CREDIT') =>
  lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountMinor, 0n);

// docs/payment-lifecycle.md §8 worked example: E 309950, B 244950, C 36743, Dp 15000, F 80000.
const example = {
  deliveryMode: 'PLATFORM_ONLY' as const,
  merchantId: 'm1',
  commissionBaseMinor: 244950n,
  commissionMinor: 36743n,
  platformDiscountMinor: 15000n,
  deliveryFeeMinor: 80000n,
  serviceFeeMinor: 0n,
  taxMinor: 0n,
  exactPayableMinor: 309950n,
  openPrepaymentMinor: 309950n,
};

describe('online posting rules (T-SETTLEMENT-002 R9; payment-lifecycle §8)', () => {
  it('are registered at version 1 with the payment slices’ kinds and sources', () => {
    const expected: [string, string, string][] = [
      ['online.captured', 'online.captured', 'payment_attempt'],
      ['online.provider_fee', 'online.provider_fee', 'payment_attempt'],
      ['online.order_completed.platform_courier', 'online.order_completed', 'payment'],
      ['online.order_completed.merchant_courier', 'online.order_completed', 'payment'],
      ['provider.payout_settled', 'provider.payout_settled', 'provider_payout'],
      ['refund.liability.prepayment', 'refund.liability', 'refund'],
      ['refund.liability.completed', 'refund.liability', 'refund'],
      ['refund.liability.unapplied_receipt', 'refund.liability', 'refund'],
      ['online.unapplied_capture', 'online.unapplied_capture', 'payment_attempt'],
      ['online.unapplied_receipt', 'online.unapplied_receipt', 'payment_attempt'],
      ['refund.disbursed', 'refund.disbursed', 'refund'],
    ];
    for (const [key, kind, sourceType] of expected) {
      const rule = ruleFor(key, 1);
      expect(rule).toMatchObject({ key, kind, sourceType, review: { status: 'DEVELOPMENT' } });
      expect(currentVersion(key)?.version).toBe(1);
    }
    expect(registryProblems(POSTING_RULES)).toEqual([]);
  });

  it('P1 balances: Dr clearing / Cr customer_prepayments; refuses a non-positive capture', () => {
    const lines = ONLINE_CAPTURED.build({ capturedMinor: 309950n });
    expect(linesText(lines)).toBe(
      'CREDIT customer_prepayments - 309950\nDEBIT payment_provider_clearing - 309950',
    );
    expect(() => ONLINE_CAPTURED.build({ capturedMinor: 0n })).toThrow('cannot be recorded');
  });

  it('P2 balances; a zero fee has no lines; a negative fee is refused', () => {
    expect(linesText(ONLINE_PROVIDER_FEE.build({ feeMinor: 9300n }))).toBe(
      'CREDIT payment_provider_clearing - 9300\nDEBIT expense_processing_fees - 9300',
    );
    expect(ONLINE_PROVIDER_FEE.build({ feeMinor: 0n })).toEqual([]);
    expect(() => ONLINE_PROVIDER_FEE.build({ feeMinor: -1n })).toThrow('cannot be recorded');
  });

  it('P3 reproduces the worked example exactly (golden)', () => {
    const lines = ONLINE_ORDER_COMPLETED_PLATFORM_COURIER.build(example);
    expect(linesText(lines)).toBe(
      [
        'CREDIT merchant_payable m1 208207',
        'CREDIT revenue_commission - 36743',
        'CREDIT revenue_delivery_fee - 80000',
        'DEBIT customer_prepayments - 309950',
        'DEBIT expense_platform_discount - 15000',
      ].join('\n'),
    );
    expect(total(lines, 'DEBIT')).toBe(324950n);
    expect(total(lines, 'CREDIT')).toBe(324950n);
  });

  it('P3 fails closed on unsupported or inconsistent snapshots', () => {
    const p3 = ONLINE_ORDER_COMPLETED_PLATFORM_COURIER;
    expect(() => p3.build({ ...example, deliveryMode: 'STORE_ONLY' })).toThrow(
      'cannot be recorded',
    );
    expect(() => p3.build({ ...example, taxMinor: 1n })).toThrow();
    expect(() => p3.build({ ...example, serviceFeeMinor: 1n })).toThrow();
    expect(() => p3.build({ ...example, exactPayableMinor: 309951n })).toThrow();
    expect(() => p3.build({ ...example, commissionMinor: 244951n })).toThrow();
    expect(() => p3.build({ ...example, openPrepaymentMinor: 309949n })).toThrow();
    expect(() => p3.build({ ...example, platformDiscountMinor: -1n })).toThrow();
  });

  it('prepayments net to zero over capture and completion', () => {
    const net = [
      ...ONLINE_CAPTURED.build({ capturedMinor: 309950n }),
      ...ONLINE_ORDER_COMPLETED_PLATFORM_COURIER.build(example),
    ]
      .filter((l) => l.code === 'customer_prepayments')
      .reduce((s, l) => s + (l.side === 'CREDIT' ? l.amountMinor : -l.amountMinor), 0n);
    expect(net).toBe(0n);
  });

  it('P3m (§3.3): the merchant is credited B − C + F and no delivery-fee revenue is booked', () => {
    const lines = ONLINE_ORDER_COMPLETED_MERCHANT_COURIER.build({
      ...example,
      deliveryMode: 'STORE_ONLY',
    });
    expect(linesText(lines)).toBe(
      [
        'CREDIT merchant_payable m1 288207',
        'CREDIT revenue_commission - 36743',
        'DEBIT customer_prepayments - 309950',
        'DEBIT expense_platform_discount - 15000',
      ].join('\n'),
    );
    expect(total(lines, 'DEBIT')).toBe(total(lines, 'CREDIT'));
    // It differs from P3 only by moving F from revenue to the merchant's payable.
    const p3 = ONLINE_ORDER_COMPLETED_PLATFORM_COURIER.build(example);
    const moved = p3
      .filter((l) => l.code !== 'revenue_delivery_fee')
      .map((l) =>
        l.code === 'merchant_payable'
          ? { ...l, amountMinor: l.amountMinor + example.deliveryFeeMinor }
          : l,
      );
    expect(linesText(lines)).toBe(linesText(moved));
    expect(() => ONLINE_ORDER_COMPLETED_MERCHANT_COURIER.build(example)).toThrow(
      'cannot be recorded',
    );
    expect(() =>
      ONLINE_ORDER_COMPLETED_MERCHANT_COURIER.build({
        ...example,
        deliveryMode: 'STORE_FIRST_THEN_PLATFORM',
        openPrepaymentMinor: 1n,
      }),
    ).toThrow('cannot be recorded');
  });

  it('P3 and P3m are alternatives: one kind and source, so one completion per payment', () => {
    const p3 = ONLINE_ORDER_COMPLETED_PLATFORM_COURIER;
    const p3m = ONLINE_ORDER_COMPLETED_MERCHANT_COURIER;
    expect([p3.kind, p3.sourceType]).toEqual([p3m.kind, p3m.sourceType]);
  });

  it('P12 settles the clearing account net of the fee', () => {
    expect(linesText(PROVIDER_PAYOUT_SETTLED.build({ netPayoutMinor: 300650n }))).toBe(
      'CREDIT payment_provider_clearing - 300650\nDEBIT bank_clearing - 300650',
    );
    expect(() => PROVIDER_PAYOUT_SETTLED.build({ netPayoutMinor: 0n })).toThrow();
    // P1 + P2 + P12 leave the clearing account at zero: 309950 captured − 9300 fee − 300650 paid.
    const clearing = [
      ...ONLINE_CAPTURED.build({ capturedMinor: 309950n }),
      ...ONLINE_PROVIDER_FEE.build({ feeMinor: 9300n }),
      ...PROVIDER_PAYOUT_SETTLED.build({ netPayoutMinor: 300650n }),
    ]
      .filter((l) => l.code === 'payment_provider_clearing')
      .reduce((s, l) => s + (l.side === 'DEBIT' ? l.amountMinor : -l.amountMinor), 0n);
    expect(clearing).toBe(0n);
  });

  it('rejects a non-bigint amount', () => {
    expect(() => ONLINE_CAPTURED.build({ capturedMinor: 5 })).toThrow();
    expect(() => ONLINE_CAPTURED.build({ capturedMinor: 5n, extra: 1 })).toThrow();
  });
});
