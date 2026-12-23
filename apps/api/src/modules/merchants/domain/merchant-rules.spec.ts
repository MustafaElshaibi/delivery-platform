import { DomainError } from '../../../common/errors/domain-error.js';
import {
  formatTime,
  hasCapability,
  localTime,
  merchantAllows,
  nextOpening,
  openStatus,
  type OpenStatusInput,
  parseMinimumOrder,
  parseTime,
  validateSchedule,
} from './merchant-rules.js';

const codeOf = (fn: () => unknown) => {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
};

describe('capabilities', () => {
  it('maps roles to capabilities (least privilege)', () => {
    expect(hasCapability('OWNER', 'members.manage')).toBe(true);
    expect(hasCapability('MANAGER', 'members.manage')).toBe(false);
    expect(hasCapability('MANAGER', 'store.hours')).toBe(true);
    expect(hasCapability('STAFF', 'store.hours')).toBe(false);
    expect(hasCapability('STAFF', 'orders.handle')).toBe(true);
    expect(hasCapability('STAFF', 'catalog.manage')).toBe(false);
  });

  it('merchant status limits member access', () => {
    expect(merchantAllows('PENDING_REVIEW', true)).toBe(true);
    expect(merchantAllows('SUSPENDED', false)).toBe(true);
    expect(merchantAllows('SUSPENDED', true)).toBe(false);
    expect(merchantAllows('REJECTED', false)).toBe(false);
  });
});

describe('time and schedule validation', () => {
  it('parses and formats times', () => {
    expect(parseTime('00:00', 'x')).toBe(0);
    expect(parseTime('23:59', 'x')).toBe(1439);
    expect(parseTime('24:00', 'x', true)).toBe(1440);
    expect(codeOf(() => parseTime('24:00', 'x'))).toBe('INVALID_HOURS');
    expect(codeOf(() => parseTime('7:00', 'x'))).toBe('INVALID_HOURS');
    expect(formatTime(1320)).toBe('22:00');
  });

  it('rejects overlaps, including an overnight interval running into the next day', () => {
    expect(() =>
      validateSchedule([
        { dayOfWeek: 1, opensMinute: 600, closesMinute: 900 },
        { dayOfWeek: 1, opensMinute: 1080, closesMinute: 1380 },
      ]),
    ).not.toThrow();
    expect(
      codeOf(() =>
        validateSchedule([
          { dayOfWeek: 1, opensMinute: 600, closesMinute: 900 },
          { dayOfWeek: 1, opensMinute: 840, closesMinute: 1000 },
        ]),
      ),
    ).toBe('INVALID_HOURS');
    // Friday 22:00–02:00 overlaps Saturday 01:00–05:00.
    expect(
      codeOf(() =>
        validateSchedule([
          { dayOfWeek: 5, opensMinute: 1320, closesMinute: 120 },
          { dayOfWeek: 6, opensMinute: 60, closesMinute: 300 },
        ]),
      ),
    ).toBe('INVALID_HOURS');
    // Saturday overnight wraps into Sunday.
    expect(
      codeOf(() =>
        validateSchedule([
          { dayOfWeek: 6, opensMinute: 1320, closesMinute: 180 },
          { dayOfWeek: 0, opensMinute: 120, closesMinute: 600 },
        ]),
      ),
    ).toBe('INVALID_HOURS');
    expect(
      codeOf(() => validateSchedule([{ dayOfWeek: 7, opensMinute: 0, closesMinute: 60 }])),
    ).toBe('INVALID_HOURS');
  });

  it('parses the minimum order as minor units', () => {
    expect(parseMinimumOrder('150000')).toBe(150000n);
    expect(parseMinimumOrder(null)).toBeNull();
    expect(codeOf(() => parseMinimumOrder('-1'))).toBe('VALIDATION_FAILED');
    expect(codeOf(() => parseMinimumOrder('1000000000000001'))).toBe('VALIDATION_FAILED');
  });
});

describe('openStatus (Asia/Aden, UTC+3, no DST)', () => {
  const base: OpenStatusInput = {
    merchantStatus: 'ACTIVE',
    storeStatus: 'ACTIVE',
    timeZone: 'Asia/Aden',
    // Thursday 10:00–23:00 and Friday 22:00–02:00 (overnight into Saturday).
    hours: [
      { dayOfWeek: 4, opensMinute: 600, closesMinute: 1380 },
      { dayOfWeek: 5, opensMinute: 1320, closesMinute: 120 },
    ],
    closures: [],
    busyUntil: null,
  };
  // 2026-11-26 is a Thursday.
  const aden = (iso: string) => new Date(`${iso}+03:00`);

  it('uses the city time zone, not UTC', () => {
    expect(localTime(aden('2026-11-26T09:30:00'), 'Asia/Aden')).toEqual({
      dayOfWeek: 4,
      minute: 570,
    });
    expect(openStatus(base, aden('2026-11-26T09:59:00')).reason).toBe('OUTSIDE_HOURS');
    expect(openStatus(base, aden('2026-11-26T10:00:00'))).toEqual({ open: true, reason: 'OPEN' });
    expect(openStatus(base, aden('2026-11-26T23:00:00')).reason).toBe('OUTSIDE_HOURS'); // close is exclusive
  });

  it('handles overnight hours past midnight', () => {
    expect(openStatus(base, aden('2026-11-27T23:30:00')).open).toBe(true); // Friday night
    expect(openStatus(base, aden('2026-11-28T01:59:00')).open).toBe(true); // Saturday early
    expect(openStatus(base, aden('2026-11-28T02:00:00')).open).toBe(false);
  });

  it('closures, busy mode and statuses win over hours, in a fixed order', () => {
    const at = aden('2026-11-26T12:00:00');
    expect(
      openStatus(
        {
          ...base,
          closures: [
            { startsAt: aden('2026-11-26T11:00:00'), endsAt: aden('2026-11-26T13:00:00') },
          ],
        },
        at,
      ).reason,
    ).toBe('TEMPORARILY_CLOSED');
    expect(openStatus({ ...base, busyUntil: aden('2026-11-26T12:30:00') }, at).reason).toBe('BUSY');
    expect(openStatus({ ...base, busyUntil: aden('2026-11-26T11:30:00') }, at).open).toBe(true);
    expect(openStatus({ ...base, storeStatus: 'PAUSED' }, at).reason).toBe('STORE_NOT_ACTIVE');
    expect(openStatus({ ...base, merchantStatus: 'PENDING_REVIEW' }, at).reason).toBe(
      'MERCHANT_NOT_ACTIVE',
    );
  });
});

describe('nextOpening (Asia/Aden)', () => {
  const at = (local: string) => new Date(`${local}+03:00`);
  // 2026-11-26 is a Thursday (4).
  const input = {
    merchantStatus: 'ACTIVE' as const,
    storeStatus: 'ACTIVE' as const,
    timeZone: 'Asia/Aden',
    hours: [
      { dayOfWeek: 4, opensMinute: 600, closesMinute: 720 },
      { dayOfWeek: 4, opensMinute: 1080, closesMinute: 120 },
    ],
    closures: [] as { startsAt: Date; endsAt: Date }[],
    busyUntil: null as Date | null,
  };

  it('is the next interval start, today or in the coming days', () => {
    expect(nextOpening(input, at('2026-11-26T09:00:30'))).toEqual({
      inDays: 0,
      dayOfWeek: 4,
      time: '10:00',
    });
    expect(nextOpening(input, at('2026-11-26T13:00:00'))).toEqual({
      inDays: 0,
      dayOfWeek: 4,
      time: '18:00',
    });
    expect(nextOpening(input, at('2026-11-27T12:00:00'))).toEqual({
      inDays: 6,
      dayOfWeek: 4,
      time: '10:00',
    });
  });

  it('is the end of busy mode or of a closure that falls inside opening hours', () => {
    const busy = { ...input, busyUntil: at('2026-11-26T11:15:00') };
    expect(nextOpening(busy, at('2026-11-26T11:00:00'))?.time).toBe('11:15');
    const closed = {
      ...input,
      closures: [{ startsAt: at('2026-11-26T08:00:00'), endsAt: at('2026-11-26T14:00:00') }],
    };
    expect(nextOpening(closed, at('2026-11-26T09:00:00'))?.time).toBe('18:00');
  });

  it('is null while open, without hours, or further than six days', () => {
    expect(nextOpening(input, at('2026-11-26T11:00:00'))).toBeNull();
    expect(nextOpening({ ...input, hours: [] }, at('2026-11-26T11:00:00'))).toBeNull();
    const month = {
      ...input,
      closures: [{ startsAt: at('2026-11-26T00:00:00'), endsAt: at('2026-12-26T00:00:00') }],
    };
    expect(nextOpening(month, at('2026-11-26T11:00:00'))).toBeNull();
  });
});
