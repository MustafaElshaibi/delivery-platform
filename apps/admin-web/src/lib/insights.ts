/** Display helpers of the Insights page. The figures themselves come from the API, computed there. */
import { z } from './zod';

/** The periods offered by a button, in days, today included. */
export const INSIGHTS_PERIODS = [1, 7, 30, 90] as const;

/** What the page is about; kept in the address, so Back and a shared link find it again. */
export const insightsSearch = z.object({
  view: z.enum(['sales', 'delivery']).optional().catch(undefined),
  marketId: z.uuid().optional().catch(undefined),
  cityId: z.uuid().optional().catch(undefined),
  storeId: z.uuid().optional().catch(undefined),
  days: z.coerce.number().int().min(1).max(92).optional().catch(undefined),
  from: z.iso.date().optional().catch(undefined),
  to: z.iso.date().optional().catch(undefined),
});
export type InsightsSearch = z.infer<typeof insightsSearch>;

/** The days asked for: two dates, or the last so many days on the market's own clock. */
export const periodOf = ({ days, from, to }: InsightsSearch) =>
  from && to ? { from, to } : { days: days ?? 7 };

/** Part of a whole in whole percent; null when there is no whole. */
export const rate = (part: number, whole: number): number | null =>
  whole === 0 ? null : Math.round((part * 100) / whole);

/**
 * How [now] compares with [before], in whole percent; null when there was nothing to compare
 * with. BigInt: amounts may be larger than a JavaScript number holds exactly.
 */
export function change(now: bigint, before: bigint): number | null {
  if (before === 0n) return null;
  const doubled = ((now - before) * 200n) / before;
  // Half a percent rounds away from zero, so +0.5% and −0.5% read alike.
  return Number((doubled + (doubled < 0n ? -1n : 1n)) / 2n);
}

/** Round axis marks from 0 up to at least [max]: three or four steps of 1, 2 or 5 × 10ⁿ. */
export function axisMarks(max: bigint, unit = 1n): bigint[] {
  if (max <= 0n) return [0n];
  let step = unit;
  for (const next = [2n, 5n, 10n]; step * 4n < max;) {
    const power = step;
    step = next.map((n) => power * n).find((s) => s * 4n >= max) ?? power * 10n;
  }
  const marks = [0n];
  while (marks.at(-1)! < max) marks.push(marks.at(-1)! + step);
  return marks;
}

/** How much of the height [value] takes, in percent with one decimal. For drawing only. */
export const share = (value: bigint, top: bigint): number =>
  top <= 0n ? 0 : Number((value * 1000n) / top) / 10;

/** Minutes for people: "4 min", and never "0 min" for something that did happen. */
export const wholeMinutes = (seconds: number): number => Math.max(1, Math.round(seconds / 60));
