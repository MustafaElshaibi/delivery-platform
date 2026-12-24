/**
 * Settlement schedules (settlement-lifecycle §4.6). Pure: the caller passes "now".
 *
 * A cutoff is a local wall time in the policy's IANA zone, computed with integer calendar
 * arithmetic. A wall time that does not exist (a DST gap) becomes the instant the clock jumps to,
 * which is the first valid instant after it. A wall time that happens twice (DST fall back) is its
 * first occurrence.
 */

export const FREQUENCIES = ['DAILY', 'WEEKLY', 'MONTHLY', 'MANUAL'] as const;

export interface Schedule {
  frequency: (typeof FREQUENCIES)[number];
  /** WEEKLY: ISO weekday, 1 = Monday … 7 = Sunday. */
  weekday?: number;
  /** MONTHLY: 1–28, so every month has it. */
  dayOfMonth?: number;
  /** `HH:mm`. */
  cutoffLocalTime: string;
  timeZone: string;
  generationDelayMinutes: number;
}

/** One revision of a schedule policy at one scope; a null value removed the override. */
export interface ScheduleRevision {
  revisionId: string;
  /** Position in the scope precedence; higher wins (market over platform). */
  rank: number;
  revision: number;
  effectiveAt: Date;
  value: Schedule | null;
}

const MINUTE = 60_000;
const DAY = 86_400_000;

const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let found = formatters.get(timeZone);
  if (!found) {
    found = new Intl.DateTimeFormat('en-US', {
      timeZone,
      hourCycle: 'h23',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
    });
    formatters.set(timeZone, found);
  }
  return found;
}

/** The wall time of an instant in a zone, written as if it were UTC. */
export function wallTime(instant: number, timeZone: string): number {
  const parts: Record<string, number> = {};
  for (const p of formatter(timeZone).formatToParts(instant)) {
    if (p.type !== 'literal') parts[p.type] = Number(p.value);
  }
  return Date.UTC(
    parts.year!,
    parts.month! - 1,
    parts.day,
    parts.hour! % 24,
    parts.minute,
    parts.second,
  );
}

const offsetAt = (instant: number, timeZone: string) => wallTime(instant, timeZone) - instant;

/** The instant of a wall time (given as a UTC-shaped number), with the DST rules above. */
export function instantOf(wall: number, timeZone: string): number {
  // The offsets in force a day either side cover any transition near this wall time.
  const offsets = [offsetAt(wall - DAY, timeZone), offsetAt(wall + DAY, timeZone)];
  const candidates = offsets.map((o) => wall - o).sort((a, b) => a - b);
  const exact = candidates.find((c) => wallTime(c, timeZone) === wall);
  if (exact !== undefined) return exact;
  // A gap: find the transition between the two candidates, to the minute.
  let before = candidates[0]!;
  let after = candidates[1]!;
  const newOffset = offsetAt(after, timeZone);
  while (after - before > MINUTE) {
    const middle = before + Math.floor((after - before) / 2 / MINUTE) * MINUTE;
    if (offsetAt(middle, timeZone) === newOffset) after = middle;
    else before = middle;
  }
  return after;
}

/** The latest cutoff of a schedule at or before `at`; null for MANUAL. */
export function latestCutoff(schedule: Schedule, at: Date): Date | null {
  if (schedule.frequency === 'MANUAL') return null;
  const [hours, minutes] = schedule.cutoffLocalTime.split(':').map(Number) as [number, number];
  const local = wallTime(at.getTime(), schedule.timeZone);
  const today = local - (((local % DAY) + DAY) % DAY);
  // From tomorrow back past one whole month: a gap can push a cutoff across midnight.
  for (let back = -1; back <= 62; back++) {
    const date = today - back * DAY;
    const calendar = new Date(date);
    if (schedule.frequency === 'WEEKLY' && (calendar.getUTCDay() || 7) !== schedule.weekday) {
      continue;
    }
    if (schedule.frequency === 'MONTHLY' && calendar.getUTCDate() !== schedule.dayOfMonth) continue;
    const instant = instantOf(date + (hours * 60 + minutes) * MINUTE, schedule.timeZone);
    if (instant <= at.getTime()) return new Date(instant);
  }
  return null;
}

/** The revision in force at an instant: per scope the last one, then the most specific value. */
export function revisionAt(
  revisions: readonly ScheduleRevision[],
  at: number,
): ScheduleRevision | null {
  const latest = new Map<number, ScheduleRevision>();
  for (const r of revisions) {
    if (r.effectiveAt.getTime() > at) continue;
    const held = latest.get(r.rank);
    const newer =
      !held ||
      r.effectiveAt > held.effectiveAt ||
      (r.effectiveAt.getTime() === held.effectiveAt.getTime() && r.revision > held.revision);
    if (newer) latest.set(r.rank, r);
  }
  return [...latest.values()].sort((a, b) => b.rank - a.rank).find((r) => r.value !== null) ?? null;
}

export interface DueCutoff {
  cutoffAt: Date;
  revisionId: string;
}

/**
 * The latest cutoff that is due: the cutoff plus its delay is not later than `now`, and the cutoff
 * falls while the schedule that produced it is in force. So a change with `effectiveFrom` governs
 * only the cutoffs from then on, and a new schedule never produces a cutoff from before it.
 */
export function latestDueCutoff(
  revisions: readonly ScheduleRevision[],
  now: Date,
): DueCutoff | null {
  // Between two consecutive change instants the schedule in force is constant.
  const changes = [...new Set(revisions.map((r) => r.effectiveAt.getTime()))]
    .filter((t) => t <= now.getTime())
    .sort((a, b) => b - a);
  let end = now.getTime();
  for (const start of changes) {
    const inForce = revisionAt(revisions, start);
    if (inForce?.value) {
      const due = now.getTime() - inForce.value.generationDelayMinutes * MINUTE;
      const cutoff = latestCutoff(inForce.value, new Date(Math.min(end, due)));
      if (cutoff && cutoff.getTime() >= start) {
        return { cutoffAt: cutoff, revisionId: inForce.revisionId };
      }
    }
    end = start - 1;
  }
  return null;
}

/**
 * The instant from which a statement may be paid (D-074l): local midnight of the local date of its
 * period end plus `waitDays`, in the schedule's zone. Null = no waiting.
 */
export function payableFrom(
  periodEnd: Date,
  waitDays: number | undefined,
  timeZone: string,
): Date | null {
  if (!waitDays) return null;
  const local = wallTime(periodEnd.getTime(), timeZone);
  const date = local - (((local % DAY) + DAY) % DAY);
  return new Date(instantOf(date + waitDays * DAY, timeZone));
}
