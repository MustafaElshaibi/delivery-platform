import {
  capturedLines,
  type OnlineCompletedInput,
  type OnlineLine,
  orderCompletedLines,
  providerFeeLines,
} from './online-postings.js';

const total = (lines: OnlineLine[], side: 'DEBIT' | 'CREDIT') =>
  lines.filter((l) => l.side === side).reduce((s, l) => s + l.amountMinor, 0n);

// docs/payment-lifecycle.md §8 worked example: E 309950, B 244950, C 36743, Dp 15000, F 80000.
const example: OnlineCompletedInput = {
  deliveryMode: 'PLATFORM_ONLY',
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

describe('online postings (payment-lifecycle §8, development proposal)', () => {
  it('P1 balances: Dr clearing / Cr customer_prepayments', () => {
    const lines = capturedLines(309950n);
    expect(total(lines, 'DEBIT')).toBe(309950n);
    expect(total(lines, 'CREDIT')).toBe(309950n);
    expect(lines.map((l) => `${l.code}:${l.side}`)).toEqual([
      'payment_provider_clearing:DEBIT',
      'customer_prepayments:CREDIT',
    ]);
    expect(() => capturedLines(0n)).toThrow();
  });

  it('P2 balances: Dr processing fees / Cr clearing, nothing for a zero fee', () => {
    const lines = providerFeeLines(9300n);
    expect(total(lines, 'DEBIT')).toBe(total(lines, 'CREDIT'));
    expect(lines.map((l) => l.code)).toEqual([
      'expense_processing_fees',
      'payment_provider_clearing',
    ]);
    expect(providerFeeLines(0n)).toEqual([]);
    expect(() => providerFeeLines(-1n)).toThrow();
  });

  it('P3 reproduces the worked example and balances', () => {
    const lines = orderCompletedLines(example);
    expect(total(lines, 'DEBIT')).toBe(324950n);
    expect(total(lines, 'CREDIT')).toBe(324950n);
    expect(lines.find((l) => l.code === 'merchant_payable')).toMatchObject({
      amountMinor: 208207n,
      ownerId: 'm1',
    });
    expect(lines.find((l) => l.code === 'customer_prepayments')?.amountMinor).toBe(309950n);
  });

  it('P3 fails closed on unsupported or inconsistent snapshots', () => {
    expect(() => orderCompletedLines({ ...example, deliveryMode: 'STORE_ONLY' })).toThrow(
      'cannot be recorded',
    );
    expect(() => orderCompletedLines({ ...example, taxMinor: 1n })).toThrow();
    expect(() => orderCompletedLines({ ...example, serviceFeeMinor: 1n })).toThrow();
    expect(() => orderCompletedLines({ ...example, exactPayableMinor: 309951n })).toThrow();
    expect(() => orderCompletedLines({ ...example, commissionMinor: 244951n })).toThrow();
    expect(() => orderCompletedLines({ ...example, openPrepaymentMinor: 309949n })).toThrow();
  });

  it('prepayments net to zero over capture and completion', () => {
    const net = [...capturedLines(309950n), ...orderCompletedLines(example)]
      .filter((l) => l.code === 'customer_prepayments')
      .reduce((s, l) => s + (l.side === 'CREDIT' ? l.amountMinor : -l.amountMinor), 0n);
    expect(net).toBe(0n);
  });
});
