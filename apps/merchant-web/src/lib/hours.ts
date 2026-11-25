/** Weekly opening-hours display helpers. The API validates schedules (INVALID_HOURS). */

/** 0 = Sunday, as the API defines dayOfWeek. */
export const DAY_NAMES = [
  'Sunday',
  'Monday',
  'Tuesday',
  'Wednesday',
  'Thursday',
  'Friday',
  'Saturday',
] as const;

export interface Interval {
  dayOfWeek: number;
  opens: string;
  closes: string;
}

/**
 * Closing "at midnight" is the end of the day. A time input can only show 00:00, while the API
 * represents the end of the day as 24:00 (00:00 as a closing minute is out of range), so a closing
 * time of 00:00 is sent as 24:00.
 */
export function closingForApi(closes: string): string {
  return closes === '00:00' ? '24:00' : closes;
}

/** The value a time input can display (it cannot show 24:00). */
export function closingForInput(closes: string): string {
  return closes === '24:00' ? '00:00' : closes;
}

/** An interval whose closing time is at or before its opening time ends the next day. */
export function endsNextDay(i: Pick<Interval, 'opens' | 'closes'>): boolean {
  return closingForApi(i.closes) <= i.opens; // "HH:MM" strings compare in time order
}

/** What the API receives for a schedule edited in time inputs. */
export function intervalsForApi(intervals: Interval[]): Interval[] {
  return sortIntervals(intervals).map((i) => ({ ...i, closes: closingForApi(i.closes) }));
}

export function describeInterval(i: Pick<Interval, 'opens' | 'closes'>): string {
  return `${i.opens}–${i.closes}${endsNextDay(i) ? ' (past midnight)' : ''}`;
}

/** Stable order for display and for the full-week PUT: by day, then opening time. */
export function sortIntervals(intervals: Interval[]): Interval[] {
  return [...intervals].sort((a, b) => a.dayOfWeek - b.dayOfWeek || a.opens.localeCompare(b.opens));
}
