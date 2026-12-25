import { changeFor } from './change.js';

describe('change to bring', () => {
  const nothing = { customerPaysWithMinor: null, changeNeededMinor: null };

  it('is computed from the cash to collect now', () => {
    expect(changeFor(10000n, 7400n, 7400n)).toEqual({
      customerPaysWithMinor: '10000',
      changeNeededMinor: '2600',
    });
  });

  it('the exact amount follows the cash to collect, lower or higher, with no change', () => {
    for (const now of [7400n, 5000n, 9000n]) {
      expect(changeFor(7400n, now, 7400n)).toEqual({
        customerPaysWithMinor: now.toString(),
        changeNeededMinor: '0',
      });
    }
  });

  it('shows nothing when not said, below the total or with no cash to collect', () => {
    expect(changeFor(null, 7400n, 7400n)).toEqual(nothing);
    expect(changeFor(null, 5000n, 7400n)).toEqual(nothing);
    expect(changeFor(8000n, 9000n, 7400n)).toEqual(nothing);
    expect(changeFor(7400n, 0n, 7400n)).toEqual(nothing);
  });
});
