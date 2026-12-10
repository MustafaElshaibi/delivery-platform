import { computeOrderRevision } from './order-revision.js';

const snapshot = [
  { id: 'a', quantity: 2, unitPriceMinor: 101n, optionPricesMinor: [1n] },
  { id: 'b', quantity: 1, unitPriceMinor: 100n, optionPricesMinor: [] },
];
const pricing = {
  currency: 'YER',
  marketId: 'market',
  deliveryFeeMinor: 0n,
  commission: { strategy: 'PERCENTAGE' as const, rateBps: 1000, fixedMinor: null },
  paymentMethod: 'CASH' as const,
  cashRoundingMinor: 10n,
  minimumOrderMinor: 0n,
};
const effective = new Map([
  ['a', 2],
  ['b', 1],
]);

describe('D-015 revision computation', () => {
  it('recomputes quantities, commission and the cash rounding line', () => {
    const result = computeOrderRevision(
      snapshot,
      effective,
      [{ orderItemId: 'a', unavailableQuantity: 1 }],
      pricing,
      300n,
    );
    expect(result.quantities.get('a')).toBe(1);
    expect(result.components?.itemsSubtotal.minor).toBe(202n);
    expect(result.components?.commission.minor).toBe(20n);
    expect(result.components?.cashRoundingMinor).toBe(-2n);
    expect(result.components?.payable.minor).toBe(200n);
  });

  it('reports minimum failure and nothing remaining separately', () => {
    expect(
      computeOrderRevision(
        snapshot,
        effective,
        [{ orderItemId: 'a', unavailableQuantity: 2 }],
        { ...pricing, minimumOrderMinor: 150n },
        300n,
      ).minimumFailed,
    ).toBe(true);
    expect(
      computeOrderRevision(
        snapshot,
        new Map([
          ['a', 0],
          ['b', 1],
        ]),
        [{ orderItemId: 'b', unavailableQuantity: 1 }],
        pricing,
        300n,
      ).components,
    ).toBeNull();
  });

  it('never raises the confirmed total and rejects invalid quantities', () => {
    expect(() =>
      computeOrderRevision(
        snapshot,
        effective,
        [{ orderItemId: 'a', unavailableQuantity: 1 }],
        pricing,
        199n,
      ),
    ).toThrow('exceeds the confirmed total');
    expect(() =>
      computeOrderRevision(
        snapshot,
        effective,
        [{ orderItemId: 'a', unavailableQuantity: 3 }],
        pricing,
        300n,
      ),
    ).toThrow('Unavailable quantities');
    expect(() =>
      computeOrderRevision(
        snapshot,
        effective,
        [
          { orderItemId: 'a', unavailableQuantity: 1 },
          { orderItemId: 'a', unavailableQuantity: 1 },
        ],
        pricing,
        300n,
      ),
    ).toThrow('Unavailable quantities');
  });
});
