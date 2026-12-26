import { describe, expect, it } from 'vitest';
import { laterAr } from '../../src/i18n/later.ar';
import { laterEn } from '../../src/i18n/later.en';
import { localDay, onStoreClock, windowText } from '../../src/lib/later';

const window = {
  startsAt: '2026-12-31T21:30:00.000Z',
  endsAt: '2026-12-31T22:30:00.000Z',
  timeZone: 'Asia/Aden',
  localDate: '2027-01-01',
  localStart: '00:30',
  localEnd: '01:30',
};

describe('orders for a later time on screen (T-ORDER-011)', () => {
  it('writes the day and window of the store’s calendar, whatever the device’s zone', () => {
    expect(localDay('2027-01-01', 'en-GB')).toBe('Fri 1 Jan');
    expect(windowText(laterEn, window, 'en-GB')).toBe('Fri 1 Jan, \u206600:30–01:30\u2069');
    expect(windowText(laterAr, window, 'ar-u-nu-latn')).toContain('\u206600:30–01:30\u2069');
    expect(onStoreClock('2026-12-31T20:00:00.000Z', window, 'en-GB')).toContain('23:00');
  });

  it('says every problem the API can report in both languages', () => {
    const issues = ['UNANSWERED', 'NOT_STARTED', 'NO_COURIER', 'STORE_UNAVAILABLE'];
    expect(Object.keys(laterEn.attention.issues)).toEqual(issues);
    expect(Object.keys(laterAr.attention.issues)).toEqual(issues);
  });
});
