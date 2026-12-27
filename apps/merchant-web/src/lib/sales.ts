/** Display helpers of the sales page. The figures themselves come from the API, computed there. */

/** The periods the API offers, in days, today included. */
export const SALES_PERIODS = [1, 7, 30, 90] as const;
export type SalesPeriod = (typeof SALES_PERIODS)[number];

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
