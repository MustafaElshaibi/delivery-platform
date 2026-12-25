import { orderedLines } from './reorder.js';

const item = (id: string, over: object = {}) => ({
  id,
  productId: `p-${id}`,
  variantId: null,
  productName: id,
  productNameAr: null,
  variantName: null,
  quantity: 3,
  unitPriceMinor: 100n,
  options: [{ optionId: 'o1', priceMinor: 20n }],
  ...over,
});

describe('orderedLines', () => {
  it('gives the choices of each line and the price of one unit with its options', () => {
    expect(orderedLines([item('a')], null)).toEqual([
      expect.objectContaining({
        productId: 'p-a',
        optionIds: ['o1'],
        quantity: 3,
        unitPriceMinor: 120n,
      }),
    ]);
  });

  it('takes the quantities of the latest revision and drops what it removed', () => {
    const revised = [
      { orderItemId: 'a', quantity: 1 },
      { orderItemId: 'b', quantity: 0 },
    ];
    const lines = orderedLines([item('a'), item('b'), item('c')], revised);
    expect(lines.map((l) => [l.productName, l.quantity])).toEqual([
      ['a', 1],
      ['c', 3],
    ]);
  });

  it('cannot repeat a choice that was recorded without its id', () => {
    const options = [{ optionId: null, priceMinor: 20n }];
    expect(orderedLines([item('a', { options })], null)[0]!.optionIds).toBeNull();
  });
});
