import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { arrivalText } from '../../src/lib/arrival';

const waiting = { fromMinutes: 35, toMinutes: 45, earliest: null, latest: null, isLate: false };
const accepted = {
  ...waiting,
  earliest: '2027-01-01T14:35:00.000Z',
  latest: '2027-01-01T14:45:00.000Z',
};

describe('the arrival time the customer was shown (D-175)', () => {
  const text = (arrival: Parameters<typeof arrivalText>[1]) =>
    arrivalText(en.orders.arrival, arrival, 'Asia/Aden', 'en-GB');

  it('is minutes until the store accepts, then times on the clock of the store', () => {
    expect(text(waiting)).toContain('\u206635–45\u2069 min after');
    expect(text(accepted)).toContain('\u206617:35–17:45\u2069');
  });

  it('says when it is late, in both languages', () => {
    const late = { ...accepted, isLate: true };
    expect(text(late)).toMatch(/^Late: .* 17:45$/);
    expect(arrivalText(ar.orders.arrival, late, 'Asia/Aden', 'ar')).toMatch(/^متأخر.*17:45$/);
  });
});
