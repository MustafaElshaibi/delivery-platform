import { formatTime } from './merchant-rules.js';
import {
  type LaterSettings,
  type LaterStore,
  laterReminderAt,
  laterTiming,
  laterWindows,
  windowView,
} from './later-windows.js';

const settings: LaterSettings = {
  daysAhead: 3,
  windowMinutes: 60,
  minNoticeMinutes: 120,
  answerMinutes: 30,
  minAnswerMinutes: 10,
  travelAllowanceMinutes: 30,
  cancelDeadlineMinutes: 120,
};

const daily = (opens: number, closes: number) =>
  Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    opensMinute: opens * 60,
    closesMinute: closes * 60,
  }));

const store = (over: Partial<LaterStore> = {}): LaterStore => ({
  timeZone: 'Asia/Aden',
  hours: daily(0, 24),
  closures: [],
  prepTimeMinutes: 15,
  noticeMinutes: null,
  ...over,
});

/** Aden is UTC+3 all year: 07:00Z is 10:00 there. */
const NOW = new Date('2027-03-01T07:00:00Z');
const list = (s: LaterStore, now = NOW, over: Partial<LaterSettings> = {}) =>
  laterWindows({ ...settings, ...over }, s, now);
const local = (at: Date, zone = 'Asia/Aden') =>
  windowView({ startsAt: at, endsAt: at }, zone).localStart;

describe('laterWindows', () => {
  it('starts after the notice and ends with the last day ahead', () => {
    const windows = list(store());
    expect(windows[0]!.startsAt.toISOString()).toBe('2027-03-01T09:00:00.000Z');
    expect(windows.at(-1)!.startsAt.toISOString()).toBe('2027-03-04T20:00:00.000Z');
    expect(windows.at(-1)!.endsAt.toISOString()).toBe('2027-03-04T21:00:00.000Z');
  });

  it.each([
    ['the market', {}, 120],
    ['the store', { noticeMinutes: 600 }, 600],
    ['preparation plus travel', { prepTimeMinutes: 240 }, 270],
  ])('takes the longest notice, here %s', (_name, over, minutes) => {
    expect(laterTiming(settings, store(over)).noticeMinutes).toBe(minutes);
    const first = list(store(over))[0]!;
    expect(first.startsAt.getTime() - NOW.getTime()).toBeGreaterThanOrEqual(minutes * 60_000);
    expect(first.startsAt.getTime() - first.cancellationDeadline.getTime()).toBe(
      Math.max(120, minutes) * 60_000,
    );
  });

  it('follows hours past midnight, on the store’s clock', () => {
    const starts = new Set(list(store({ hours: daily(18, 2) })).map((w) => local(w.startsAt)));
    expect([...starts].sort()).toEqual(
      [0, 1, 18, 19, 20, 21, 22, 23].map((h) => formatTime(h * 60)),
    );
  });

  it('leaves out known closures', () => {
    const closure = {
      startsAt: new Date('2027-03-01T10:30:00Z'),
      endsAt: new Date('2027-03-01T11:00:00Z'),
    };
    const starts = list(store({ closures: [closure] })).map((w) => w.startsAt.toISOString());
    expect(starts).not.toContain('2027-03-01T10:00:00.000Z');
    expect(starts).toContain('2027-03-01T11:00:00.000Z');
  });

  it('gives the store 30 minutes to answer, from its next opening when closed', () => {
    expect(list(store())[0]!.acceptanceDeadline.toISOString()).toBe('2027-03-01T07:30:00.000Z');
    // Opens at 12:00 local (09:00Z).
    const closed = list(store({ hours: daily(12, 20) }));
    const afternoon = closed.find((w) => local(w.startsAt) === '15:00')!;
    expect(afternoon.answerFrom.toISOString()).toBe('2027-03-01T09:00:00.000Z');
    expect(afternoon.acceptanceDeadline.toISOString()).toBe('2027-03-01T09:30:00.000Z');
  });

  it('never lets the answer run past the last moment the order can be made', () => {
    // Opens at 12:00 local; the 13:00 window must be started by 12:15.
    const first = list(store({ hours: daily(12, 20) }))[0]!;
    expect(local(first.startsAt)).toBe('13:00');
    expect(first.acceptanceDeadline.toISOString()).toBe('2027-03-01T09:15:00.000Z');
  });

  it('offers nothing to a store without opening hours', () => {
    expect(list(store({ hours: [] }))).toEqual([]);
  });

  it('skips the hour the clock skips and stays on whole local hours across summer time', () => {
    // London moves from 01:00 to 02:00 on 2027-03-28.
    const zone = 'Europe/London';
    const windows = list(store({ timeZone: zone }), new Date('2027-03-27T20:00:00Z'), {
      daysAhead: 1,
    });
    const onDay = windows
      .map((w) => windowView(w, zone))
      .filter((v) => v.localDate === '2027-03-28');
    expect(onDay).toHaveLength(23);
    expect(onDay.every((v) => v.localStart.endsWith(':00'))).toBe(true);
    expect(onDay.map((v) => v.localStart)).not.toContain('01:00');
  });
});

describe('laterReminderAt', () => {
  it('comes the usual delay after the answer time starts, or halfway when that is too late', () => {
    const first = list(store())[0]!;
    expect(laterReminderAt(first, 3, NOW).toISOString()).toBe('2027-03-01T07:03:00.000Z');
    expect(laterReminderAt(first, 45, NOW).toISOString()).toBe('2027-03-01T07:15:00.000Z');
  });
});
