import { describe, expect, it } from 'vitest';
import {
  axisMarks,
  change,
  insightsSearch,
  periodOf,
  rate,
  share,
  wholeMinutes,
} from '../../src/lib/insights';
import { insightsAr } from '../../src/i18n/insights.ar';
import { insightsEn } from '../../src/i18n/insights.en';

describe('Insights page helpers (T-WEB-020)', () => {
  it('compares in whole percent, and not at all with nothing', () => {
    expect(change(150n, 100n)).toBe(50);
    expect(change(50n, 100n)).toBe(-50);
    expect(change(100n, 100n)).toBe(0);
    expect(change(0n, 100n)).toBe(-100);
    expect(change(1005n, 1000n)).toBe(1);
    expect(change(995n, 1000n)).toBe(-1);
    expect(change(1004n, 1000n)).toBe(0);
    expect(change(5n, 0n)).toBeNull();
    expect(change(30_000_000_000_000_000n, 10_000_000_000_000_000n)).toBe(200);
  });

  it('marks the axis in round steps that cover the highest column', () => {
    expect(axisMarks(0n)).toEqual([0n]);
    expect(axisMarks(1n)).toEqual([0n, 1n]);
    expect(axisMarks(3n)).toEqual([0n, 1n, 2n, 3n]);
    expect(axisMarks(9n)).toEqual([0n, 5n, 10n]);
    expect(axisMarks(70n)).toEqual([0n, 20n, 40n, 60n, 80n]);
    // Whole currency units only: 1,234.00 with two decimals.
    expect(axisMarks(123_400n, 100n)).toEqual([0n, 50_000n, 100_000n, 150_000n]);
    for (let max = 1n; max < 3000n; max += 7n) {
      const marks = axisMarks(max);
      expect(marks.at(-1)! >= max && marks.length <= 5).toBe(true);
    }
  });

  it('draws within the plot and names at least a minute', () => {
    expect(share(1n, 3n)).toBe(33.3);
    expect(share(3n, 3n)).toBe(100);
    expect(share(0n, 0n)).toBe(0);
    expect([0, 20, 89, 90, 600].map(wholeMinutes)).toEqual([1, 1, 1, 2, 10]);
  });

  it('asks for a week unless the address names days or two dates', () => {
    const asked = (search: object) => periodOf(insightsSearch.parse(search));
    expect(asked({})).toEqual({ days: 7 });
    expect(asked({ days: '30' })).toEqual({ days: 30 });
    expect(asked({ days: '500', from: 'x' })).toEqual({ days: 7 });
    expect(asked({ from: '2026-12-01', to: '2026-12-05', days: 30 })).toEqual({
      from: '2026-12-01',
      to: '2026-12-05',
    });
    expect(rate(1, 3)).toBe(33);
    expect(rate(0, 0)).toBeNull();
  });

  it('has a word for every reason in both languages', () => {
    expect(Object.keys(insightsAr.reasons)).toEqual(Object.keys(insightsEn.reasons));
    expect(Object.keys(insightsAr.closed)).toEqual(Object.keys(insightsEn.closed));
  });
});
