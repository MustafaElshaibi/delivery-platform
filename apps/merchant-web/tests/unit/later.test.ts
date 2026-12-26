import { describe, expect, it } from 'vitest';
import { optionalCount } from '../../src/components/later-orders-card';
import { laterEn } from '../../src/i18n/later.en';
import {
  byWindow,
  isUpcoming,
  localDay,
  mayStart,
  onStoreClock,
  timeLeft,
  windowText,
} from '../../src/lib/later';

const window = {
  startsAt: '2026-12-31T21:30:00.000Z',
  endsAt: '2026-12-31T22:30:00.000Z',
  timeZone: 'Asia/Aden',
  localDate: '2027-01-01',
  localStart: '00:30',
  localEnd: '01:30',
};
const order = (status: string, deadline: string | null, startsAt = window.startsAt) => ({
  status,
  cancellationDeadline: deadline,
  deliveryWindow: deadline ? { ...window, startsAt } : null,
});
const now = Date.parse('2026-12-31T10:00:00Z');

describe('orders for a later time on screen (T-ORDER-011)', () => {
  it('writes the day and window of the store’s calendar, whatever the device’s zone', () => {
    expect(localDay('2027-01-01', 'en-GB')).toBe('Fri 1 Jan');
    expect(windowText(laterEn, window, 'en-GB')).toBe('Fri 1 Jan, \u206600:30–01:30\u2069');
    expect(onStoreClock('2026-12-31T20:00:00.000Z', window, 'en-GB')).toContain('23:00');
  });

  it('lets an order be started only once the customer can no longer cancel', () => {
    expect(mayStart({ cancellationDeadline: null }, now)).toBe(true);
    expect(mayStart({ cancellationDeadline: '2026-12-31T10:00:01Z' }, now)).toBe(false);
    expect(mayStart({ cancellationDeadline: '2026-12-31T10:00:00Z' }, now)).toBe(true);
  });

  it('keeps only accepted later orders that cannot start yet in "Upcoming", earliest first', () => {
    const later = '2026-12-31T12:00:00Z';
    expect(isUpcoming(order('ACCEPTED', later), now)).toBe(true);
    expect(isUpcoming(order('PLACED', later), now)).toBe(false);
    expect(isUpcoming(order('ACCEPTED', '2026-12-31T09:00:00Z'), now)).toBe(false);
    expect(isUpcoming(order('ACCEPTED', null), now)).toBe(false);
    const second = order('ACCEPTED', later, '2027-01-02T00:00:00Z');
    const first = order('ACCEPTED', later);
    expect([second, first].sort(byWindow)).toEqual([first, second]);
  });

  it('shows hours only for the long answer times of a later order', () => {
    expect(timeLeft(245)).toBe('4:05');
    expect(timeLeft(1800)).toBe('30:00');
    expect(timeLeft(38_400)).toBe('10:40:00');
  });

  it('reads the two numbers of the settings, in any digits', () => {
    expect(optionalCount('', 1440)).toBeNull();
    expect(optionalCount(' ١٨٠ ', 1440)).toBe(180);
    expect(optionalCount('1440', 1440)).toBe(1440);
    for (const bad of ['0', '1441', '-1', '1.5', 'abc']) {
      expect(optionalCount(bad, 1440)).toBeNaN();
    }
  });
});
