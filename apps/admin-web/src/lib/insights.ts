import { z } from './zod';

/** The periods offered, in days, today included; the API counts them on the market's clock. */
export const INSIGHTS_PERIODS = [7, 30, 90] as const;
const USUAL = 30;

const day = z.iso.date();
const scope = { cityId: z.uuid().optional(), storeId: z.uuid().optional() };

/** What the API is asked: so many days up to today, or a first and a last day. */
export const insightsAsk = z.object({
  marketId: z.uuid(),
  ...scope,
  days: z.coerce.number().int().min(1).max(92).optional(),
  from: day.optional(),
  to: day.optional(),
});
export type InsightsAsk = z.infer<typeof insightsAsk>;

/** The choices as the page's address holds them; a hand-edited part is dropped, not refused. */
export const insightsSearch = z.object({
  marketId: z.uuid().optional().catch(undefined),
  cityId: scope.cityId.catch(undefined),
  storeId: scope.storeId.catch(undefined),
  days: z.literal(INSIGHTS_PERIODS).optional().catch(undefined),
  from: day.optional().catch(undefined),
  to: day.optional().catch(undefined),
});
export type InsightsSearch = z.infer<typeof insightsSearch>;

/** Dates win over a number of days; with neither, the last thirty days. */
export function askOf(search: InsightsSearch, marketId: string): InsightsAsk {
  const { cityId, storeId, from, to } = search;
  const period = from && to ? { from, to } : { days: search.days ?? USUAL };
  return {
    marketId,
    ...(cityId ? { cityId } : {}),
    ...(storeId ? { storeId } : {}),
    ...period,
  };
}
