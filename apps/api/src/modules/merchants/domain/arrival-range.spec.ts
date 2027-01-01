import { arrivalRange } from './arrival-range.js';

const policy = { enabled: true, minutesPerKm: 4, handoverMinutes: 8, rangeMinutes: 10 };

describe('arrivalRange (D-175)', () => {
  it('adds preparation, handover and the way, from a whole five minutes', () => {
    expect(arrivalRange(policy, 20, 2000)).toEqual({ fromMinutes: 35, toMinutes: 45 });
    expect(arrivalRange(policy, 20, 0)).toEqual({ fromMinutes: 25, toMinutes: 35 });
  });

  it('always holds the estimate with time to spare', () => {
    for (let prep = 1; prep <= 60; prep++) {
      for (const meters of [0, 1, 999, 1001, 4321]) {
        const estimate = prep + 8 + Math.ceil((meters * 4) / 1000);
        const range = arrivalRange(policy, prep, meters)!;
        expect(range.fromMinutes).toBeLessThanOrEqual(estimate);
        expect(range.toMinutes).toBeGreaterThan(estimate + 4);
      }
    }
  });

  it('is nothing where it is switched off', () => {
    expect(arrivalRange({ ...policy, enabled: false }, 20, 2000)).toBeNull();
  });
});
