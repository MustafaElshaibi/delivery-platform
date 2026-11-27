import { describe, expect, it } from 'vitest';
import {
  closingForInput,
  describeInterval,
  endsNextDay,
  intervalsForApi,
  sortIntervals,
} from '../../src/lib/hours';
import { formatMinor, formatMoney, minorToInput, parseMajor } from '../../src/lib/money';
import { formatInZone, isoToZonedLocal, zonedLocalToIso } from '../../src/lib/zoned-time';

describe('money display (minor units, exact)', () => {
  it('formats minor units with the currency exponent', () => {
    expect(formatMinor('150050', 2)).toBe('1,500.50');
    expect(formatMinor('5', 2)).toBe('0.05');
    expect(formatMinor('0', 2)).toBe('0.00');
    expect(formatMinor('1500', 0)).toBe('1,500');
    expect(formatMinor('1234', 3)).toBe('1.234');
    expect(formatMoney('310000', { code: 'YER', exponent: 2 })).toBe('3,100.00 YER');
  });

  it('keeps 16-digit amounts exact (beyond Number precision)', () => {
    expect(formatMinor('9999999999999999', 2)).toBe('99,999,999,999,999.99');
    expect(parseMajor('99999999999999.99', 2)).toBe('9999999999999999');
  });

  it('parses typed amounts into minor units', () => {
    expect(parseMajor('1500', 2)).toBe('150000');
    expect(parseMajor('1500.5', 2)).toBe('150050');
    expect(parseMajor(' 1,500.50 ', 2)).toBe('150050');
    expect(parseMajor('0.05', 2)).toBe('5');
    expect(parseMajor('0', 2)).toBe('0');
    expect(parseMajor('007', 0)).toBe('7');
    expect(parseMajor('1.234', 3)).toBe('1234');
  });

  it('refuses amounts the currency cannot represent', () => {
    expect(parseMajor('1.005', 2)).toBeNull(); // more decimals than the exponent
    expect(parseMajor('1.5', 0)).toBeNull();
    expect(parseMajor('-1', 2)).toBeNull();
    expect(parseMajor('1e3', 2)).toBeNull();
    expect(parseMajor('', 2)).toBeNull();
    expect(parseMajor('.5', 2)).toBeNull();
    expect(parseMajor('100000000000000.00', 2)).toBeNull(); // 17 digits of minor units
  });

  it('round-trips through the input text', () => {
    for (const minor of ['0', '5', '150050', '9999999999999999']) {
      expect(parseMajor(minorToInput(minor, 2), 2)).toBe(minor);
    }
  });
});

describe('branch-local time', () => {
  it('reads wall time in the branch zone, not the browser zone', () => {
    expect(zonedLocalToIso('2026-11-25T14:00', 'Asia/Aden')).toBe('2026-11-25T11:00:00.000Z');
    expect(zonedLocalToIso('2026-11-25T14:00', 'UTC')).toBe('2026-11-25T14:00:00.000Z');
    expect(zonedLocalToIso('2026-11-25T00:30', 'Asia/Aden')).toBe('2026-11-24T21:30:00.000Z');
  });

  it('follows daylight-saving rules of the zone', () => {
    expect(zonedLocalToIso('2026-01-15T09:00', 'America/New_York')).toBe(
      '2026-01-15T14:00:00.000Z',
    );
    expect(zonedLocalToIso('2026-07-15T09:00', 'America/New_York')).toBe(
      '2026-07-15T13:00:00.000Z',
    );
    // 02:30 does not exist on 8 March 2026 in New York: resolves after the jump (03:30 EDT).
    expect(zonedLocalToIso('2026-03-08T02:30', 'America/New_York')).toBe(
      '2026-03-08T07:30:00.000Z',
    );
  });

  it('converts back for inputs and display', () => {
    expect(isoToZonedLocal('2026-11-25T11:00:00.000Z', 'Asia/Aden')).toBe('2026-11-25T14:00');
    expect(formatInZone('2026-11-25T11:00:00.000Z', 'Asia/Aden')).toBe('Wed 25 Nov, 14:00');
  });

  it('rejects malformed input', () => {
    expect(zonedLocalToIso('25/11/2026 14:00', 'Asia/Aden')).toBeNull();
    expect(zonedLocalToIso('', 'Asia/Aden')).toBeNull();
  });
});

describe('opening hours display', () => {
  it('marks intervals that end after midnight', () => {
    expect(endsNextDay({ opens: '18:00', closes: '02:00' })).toBe(true);
    expect(endsNextDay({ opens: '10:00', closes: '10:00' })).toBe(true); // 24 hours
    expect(endsNextDay({ opens: '10:00', closes: '23:00' })).toBe(false);
    const past = ' (past midnight)';
    expect(describeInterval({ opens: '18:00', closes: '02:00' }, past)).toBe(
      '18:00–02:00 (past midnight)',
    );
    expect(describeInterval({ opens: '00:00', closes: '24:00' }, past)).toBe('00:00–24:00');
  });

  it('sorts by day then opening time', () => {
    expect(
      sortIntervals([
        { dayOfWeek: 1, opens: '17:00', closes: '23:00' },
        { dayOfWeek: 0, opens: '10:00', closes: '14:00' },
        { dayOfWeek: 1, opens: '10:00', closes: '14:00' },
      ]).map((i) => `${i.dayOfWeek} ${i.opens}`),
    ).toEqual(['0 10:00', '1 10:00', '1 17:00']);
  });

  it('sends a midnight closing as the end of the day (24:00)', () => {
    expect(
      intervalsForApi([
        { dayOfWeek: 2, opens: '18:00', closes: '00:00' },
        { dayOfWeek: 1, opens: '00:00', closes: '00:00' },
        { dayOfWeek: 3, opens: '18:00', closes: '02:00' },
      ]),
    ).toEqual([
      { dayOfWeek: 1, opens: '00:00', closes: '24:00' }, // the whole day
      { dayOfWeek: 2, opens: '18:00', closes: '24:00' }, // until midnight, same day
      { dayOfWeek: 3, opens: '18:00', closes: '02:00' }, // past midnight
    ]);
    expect(endsNextDay({ opens: '18:00', closes: '00:00' })).toBe(false);
    expect(closingForInput('24:00')).toBe('00:00');
    expect(closingForInput('23:00')).toBe('23:00');
  });
});
