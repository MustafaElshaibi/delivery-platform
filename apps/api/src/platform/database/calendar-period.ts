import type { PrismaService } from './prisma.service.js';

/** Whole calendar days on one clock, beside as many days before them. Ends are exclusive. */
export interface CalendarPeriod {
  timezone: string;
  /** `YYYY-MM-DD`, both included. */
  from: string;
  to: string;
  days: number;
  start: Date;
  /** Now while the last day is today, otherwise the midnight that ends it. */
  end: Date;
  previousStart: Date;
  /** The same time of day as `end`, so a day that has just begun is not compared with a whole one. */
  previousEnd: Date;
}

/** The dates `from` to `to` on the clock of `timezone`, by the database clock. */
export async function calendarPeriod(
  db: Pick<PrismaService, '$queryRaw'>,
  timezone: string,
  from: string,
  to: string,
): Promise<CalendarPeriod> {
  const [row] = await db.$queryRaw<Omit<CalendarPeriod, 'timezone' | 'from' | 'to'>[]>`
    SELECT (t - f + 1)::int AS days,
           f::timestamp AT TIME ZONE ${timezone} AS start,
           local_end AT TIME ZONE ${timezone} AS end,
           (f - (t - f + 1))::timestamp AT TIME ZONE ${timezone} AS "previousStart",
           (local_end - make_interval(days => t - f + 1)) AT TIME ZONE ${timezone}
             AS "previousEnd"
      FROM (SELECT ${from}::date AS f, ${to}::date AS t,
                   least((${to}::date + 1)::timestamp, now() AT TIME ZONE ${timezone})
                     AS local_end) p`;
  return { timezone, from, to, ...row! };
}

/** Today and the date `daysBefore` days ago on that clock, as `YYYY-MM-DD`. */
export async function calendarToday(
  db: Pick<PrismaService, '$queryRaw'>,
  timezone: string,
  daysBefore = 0,
): Promise<{ today: string; before: string }> {
  const [row] = await db.$queryRaw<{ today: string; before: string }[]>`
    SELECT to_char(d, 'YYYY-MM-DD') AS today,
           to_char(d - ${daysBefore}::int, 'YYYY-MM-DD') AS before
      FROM (SELECT (now() AT TIME ZONE ${timezone})::date AS d) clock`;
  return row!;
}
