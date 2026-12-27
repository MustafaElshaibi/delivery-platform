import { averageMinor } from './sales-period.js';

describe('averageMinor', () => {
  it('has no average without an order', () => {
    expect(averageMinor(0n, 0)).toBeNull();
  });

  it('rounds half up in whole minor units', () => {
    expect(averageMinor(10n, 4)).toBe(3n); // 2.5
    expect(averageMinor(10n, 3)).toBe(3n); // 3.33
    expect(averageMinor(11n, 3)).toBe(4n); // 3.67
    expect(averageMinor(0n, 5)).toBe(0n);
  });

  it('stays exact above the safe integers of JavaScript', () => {
    expect(averageMinor(9_007_199_254_740_993n * 2n, 2)).toBe(9_007_199_254_740_993n);
  });
});
