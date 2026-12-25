/**
 * Delivery windows of orders for a later time (T-ORDER-011, D-100 to D-116). Pure: the caller
 * gives the clock, the store's facts and the market's settings.
 *
 * A window is one slot of the store's local clock, counted from local midnight. It is offered
 * when it lies wholly inside the opening hours and outside every known closure, starts no sooner
 * than the longest notice, is at most `daysAhead` calendar days ahead, and leaves the store time
 * to answer. "Busy" never blocks one: it means "not right now" (D-108).
 */
import {
  formatTime,
  type HoursInterval,
  nextOpenInstant,
  openStatus,
  weekRanges,
} from './merchant-rules.js';

const MINUTE = 60_000;

export interface LaterSettings {
  daysAhead: number;
  windowMinutes: number;
  minNoticeMinutes: number;
  answerMinutes: number;
  minAnswerMinutes: number;
  travelAllowanceMinutes: number;
  cancelDeadlineMinutes: number;
}

export interface LaterStore {
  timeZone: string;
  hours: HoursInterval[];
  closures: { startsAt: Date; endsAt: Date }[];
  prepTimeMinutes: number;
  /** The store's own notice; null: none beyond the market's. */
  noticeMinutes: number | null;
}

export interface WindowTimes {
  startsAt: Date;
  endsAt: Date;
}

export interface LaterWindow extends WindowTimes {
  /** D-103: the store answers by then or the order expires. */
  acceptanceDeadline: Date;
  /** When the store's answer time starts: now, or its next opening. */
  answerFrom: Date;
  /** D-109: free cancellation and "no preparing yet" both end here. */
  cancellationDeadline: Date;
}

/** A window with the store's local date and clock, as every read shows it. */
export interface WindowView extends WindowTimes {
  timeZone: string;
  /** YYYY-MM-DD, in the store's time zone. */
  localDate: string;
  localStart: string;
  localEnd: string;
}

interface LocalDate {
  year: number;
  month: number;
  day: number;
  minute: number;
}

function localParts(at: Date, timeZone: string): LocalDate {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(at);
  const get = (type: string) => Number(parts.find((p) => p.type === type)?.value);
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    minute: get('hour') * 60 + get('minute'),
  };
}

const offsetAt = (instant: number, timeZone: string): number => {
  const l = localParts(new Date(instant), timeZone);
  return Date.UTC(l.year, l.month - 1, l.day, 0, l.minute) - (instant - (instant % MINUTE));
};

/** The instant a local clock time happens, or null when the clock skips it (summer time). */
function instantOf(dayUtc: number, minute: number, timeZone: string): Date | null {
  const wall = dayUtc + minute * MINUTE;
  let t = wall - offsetAt(wall, timeZone);
  t = wall - offsetAt(t, timeZone);
  return t + offsetAt(t, timeZone) === wall ? new Date(t) : null;
}

export function windowView(w: WindowTimes, timeZone: string): WindowView {
  const from = localParts(w.startsAt, timeZone);
  const to = localParts(w.endsAt, timeZone);
  const two = (n: number) => String(n).padStart(2, '0');
  return {
    startsAt: w.startsAt,
    endsAt: w.endsAt,
    timeZone,
    localDate: `${from.year}-${two(from.month)}-${two(from.day)}`,
    localStart: formatTime(from.minute),
    localEnd: formatTime(to.minute),
  };
}

/** Opening hours as merged minute-of-week ranges: a window may run across adjacent ones. */
function openRanges(hours: HoursInterval[]): [number, number][] {
  const merged: [number, number][] = [];
  for (const [a, b] of hours.flatMap(weekRanges).sort((x, y) => x[0] - y[0])) {
    const last = merged.at(-1);
    if (last && a <= last[1]) last[1] = Math.max(last[1], b);
    else merged.push([a, b]);
  }
  return merged;
}

/** Minutes of notice, preparation plus travel, and the lead of the cancellation deadline. */
export function laterTiming(settings: LaterSettings, store: LaterStore) {
  const makeMinutes = store.prepTimeMinutes + settings.travelAllowanceMinutes;
  const storeNotice = store.noticeMinutes ?? 0;
  return {
    makeMinutes,
    noticeMinutes: Math.max(settings.minNoticeMinutes, storeNotice, makeMinutes),
    cancelLeadMinutes: Math.max(settings.cancelDeadlineMinutes, storeNotice, makeMinutes),
  };
}

/**
 * The windows a customer may choose at `now`, earliest first. The store and its merchant are
 * active (the caller checks); capacity is the caller's too.
 */
export function laterWindows(
  settings: LaterSettings,
  store: LaterStore,
  now: Date,
): LaterWindow[] {
  const facts = {
    merchantStatus: 'ACTIVE' as const,
    storeStatus: 'ACTIVE' as const,
    timeZone: store.timeZone,
    hours: store.hours,
    closures: store.closures,
    busyUntil: null,
  };
  // D-103: the answer time runs from now, or from the next opening when closed. A store with no
  // opening within a week has no answer time, so no window.
  const answerFrom = openStatus(facts, now).open ? now : nextOpenInstant(facts, now);
  if (!answerFrom) return [];

  const timing = laterTiming(settings, store);
  const earliest = now.getTime() + timing.noticeMinutes * MINUTE;
  const open = openRanges(store.hours);
  const today = localParts(now, store.timeZone);
  const todayUtc = Date.UTC(today.year, today.month - 1, today.day);
  const windows: LaterWindow[] = [];

  for (let ahead = 0; ahead <= settings.daysAhead; ahead += 1) {
    const dayUtc = todayUtc + ahead * 1440 * MINUTE;
    const dayOfWeek = new Date(dayUtc).getUTCDay();
    for (let minute = 0; minute < 1440; minute += settings.windowMinutes) {
      const startsAt = instantOf(dayUtc, minute, store.timeZone);
      if (!startsAt || startsAt.getTime() < earliest) continue;
      // A window never crosses local midnight (its length divides a day), so hours past
      // midnight are the next day's first range.
      const weekMinute = dayOfWeek * 1440 + minute;
      const end = weekMinute + settings.windowMinutes;
      if (!open.some(([a, b]) => a <= weekMinute && end <= b)) continue;
      const endsAt = new Date(startsAt.getTime() + settings.windowMinutes * MINUTE);
      if (store.closures.some((c) => c.startsAt < endsAt && startsAt < c.endsAt)) continue;

      // D-103: never later than the last moment the order can still be made.
      const lastMoment = startsAt.getTime() - timing.makeMinutes * MINUTE;
      if (lastMoment - answerFrom.getTime() < settings.minAnswerMinutes * MINUTE) continue;
      windows.push({
        startsAt,
        endsAt,
        answerFrom,
        acceptanceDeadline: new Date(
          Math.min(answerFrom.getTime() + settings.answerMinutes * MINUTE, lastMoment),
        ),
        cancellationDeadline: new Date(startsAt.getTime() - timing.cancelLeadMinutes * MINUTE),
      });
    }
  }
  return windows;
}

/** When the store is reminded: the usual delay after its answer time starts, inside it. */
export function laterReminderAt(window: LaterWindow, reminderMinutes: number, now: Date): Date {
  const usual = window.answerFrom.getTime() + reminderMinutes * MINUTE;
  if (usual < window.acceptanceDeadline.getTime()) return new Date(usual);
  return new Date(now.getTime() + (window.acceptanceDeadline.getTime() - now.getTime()) / 2);
}
