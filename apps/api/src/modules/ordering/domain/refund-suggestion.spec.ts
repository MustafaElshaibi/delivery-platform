import { refundSuggestions } from './refund-suggestion.js';

const lines = [
  { orderItemId: 'a', quantity: 1, lineTotalMinor: 100000n, discountShareMinor: 10000n },
  { orderItemId: 'b', quantity: 2, lineTotalMinor: 33333n, discountShareMinor: 3333n },
  { orderItemId: 'c', quantity: 0, lineTotalMinor: 0n, discountShareMinor: 0n },
];

describe('refund suggestions of discounted lines (ADR-0048)', () => {
  it.each(['MERCHANT', 'PLATFORM'] as const)('balances, %s funded', (fundedBy) => {
    const commissionMinor = 12001n;
    const result = refundSuggestions({ lines, commissionMinor, fundedBy });
    expect(result.map((l) => l.orderItemId)).toEqual(['a', 'b']);
    let commission = 0n;
    for (const { refundMinor, allocation: x } of result) {
      expect(
        x.merchantPayableReversalMinor + x.commissionReversalMinor + x.platformAbsorbedMinor,
      ).toBe(refundMinor + x.platformDiscountReversalMinor);
      commission += x.commissionReversalMinor;
    }
    expect(commission).toBe(commissionMinor);
    // The customer gets back what they paid for the lines, whoever paid for the discount.
    expect(result.reduce((n, l) => n + l.refundMinor, 0n)).toBe(120000n);
  });
});
