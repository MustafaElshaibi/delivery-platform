import { changeFor } from './change.js';

describe('change to bring', () => {
  it('is computed from the cash to collect now', () => {
    expect(changeFor(10000n, 7400n)).toEqual({
      customerPaysWithMinor: '10000',
      changeNeededMinor: '2600',
    });
    expect(changeFor(7400n, 7400n).changeNeededMinor).toBe('0');
  });

  it('shows nothing when not said, below the total or with no cash to collect', () => {
    const nothing = { customerPaysWithMinor: null, changeNeededMinor: null };
    expect(changeFor(null, 7400n)).toEqual(nothing);
    expect(changeFor(7000n, 7400n)).toEqual(nothing);
    expect(changeFor(7000n, 0n)).toEqual(nothing);
  });
});
