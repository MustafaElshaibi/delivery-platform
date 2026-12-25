import { localDateTime } from './receipt.js';

describe('receipt formatting', () => {
  it('writes the date and time of the given zone, across a day boundary', () => {
    const at = new Date('2027-02-07T22:30:00Z');
    expect(localDateTime(at, 'Asia/Aden')).toBe('2027-02-08 01:30');
    expect(localDateTime(at, 'UTC')).toBe('2027-02-07 22:30');
  });
});
