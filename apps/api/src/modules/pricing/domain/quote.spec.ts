import { computeQuote, type QuoteInput } from './quote.js';

const base: QuoteInput = {
  currency: 'YER',
  marketId: 'market-aden',
  lines: [
    { unitPriceMinor: 120000n, optionPricesMinor: [], quantity: 1 }, // 1,200.00
    { unitPriceMinor: 62475n, optionPricesMinor: [], quantity: 2 }, // 2 × 624.75
  ],
  deliveryFeeMinor: 65000n,
  commission: { strategy: 'PERCENTAGE', rateBps: 1500, fixedMinor: null },
  paymentMethod: 'CASH',
  cashRoundingMinor: 100n,
  minimumOrderMinor: null,
};

describe('Quote formula (pricing-and-inventory.md, D-011, D-003a)', () => {
  it('computes every component; commission on items only; cash rounds the payable once', () => {
    const q = computeQuote(base);
    expect(q.lineTotals.map((m) => m.minor)).toEqual([120000n, 124950n]);
    expect(q.itemsSubtotal.minor).toBe(244950n);
    expect(q.commissionBase.minor).toBe(244950n);
    expect(q.commission.minor).toBe(36743n); // 36742.5 half-up (worked example)
    expect(q.deliveryFee.minor).toBe(65000n);
    expect(q.exactPayable.minor).toBe(309950n);
    expect(q.cashRoundingMinor).toBe(50n);
    expect(q.payable.minor).toBe(310000n); // worked example: E = 309950, R = 310000
    expect([q.serviceFee.minor, q.tax.minor, q.merchantDiscounts.minor]).toEqual([0n, 0n, 0n]);
  });

  it('online payments use the exact amount', () => {
    const q = computeQuote({ ...base, paymentMethod: 'ONLINE' });
    expect(q.cashRoundingMinor).toBe(0n);
    expect(q.payable.minor).toBe(309950n);
  });

  it('options add to the unit price before multiplying by the quantity', () => {
    const q = computeQuote({
      ...base,
      lines: [{ unitPriceMinor: 200000n, optionPricesMinor: [20000n, 5000n], quantity: 3 }],
    });
    expect(q.itemsSubtotal.minor).toBe(675000n);
  });

  it('a fixed commission never exceeds the commission base', () => {
    const fixed = (fixedMinor: bigint) =>
      computeQuote({ ...base, commission: { strategy: 'FIXED', rateBps: null, fixedMinor } })
        .commission.minor;
    expect(fixed(10000n)).toBe(10000n);
    expect(fixed(999999999n)).toBe(244950n);
  });

  it('enforces the store minimum on the items subtotal, and refuses an empty cart', () => {
    expect(() => computeQuote({ ...base, minimumOrderMinor: 244951n })).toThrow(
      expect.objectContaining({ code: 'MINIMUM_ORDER_NOT_MET' }),
    );
    expect(computeQuote({ ...base, minimumOrderMinor: 244950n }).itemsSubtotal.minor).toBe(244950n);
    expect(() => computeQuote({ ...base, lines: [] })).toThrow(
      expect.objectContaining({ code: 'CART_EMPTY' }),
    );
  });

  it('rounding below half is a platform loss shown as a negative line', () => {
    const q = computeQuote({ ...base, deliveryFeeMinor: 64990n }); // exact 309940
    expect(q.cashRoundingMinor).toBe(-40n);
    expect(q.payable.minor).toBe(309900n);
  });
});
