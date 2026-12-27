/** The periods a merchant can choose, in calendar days of the branch, today included. */
export const SALES_PERIODS = [1, 7, 30, 90] as const;
export type SalesPeriod = (typeof SALES_PERIODS)[number];

/** What one order brings on average, rounded half up to a minor unit; null without an order. */
export function averageMinor(totalMinor: bigint, count: number): bigint | null {
  if (count <= 0) return null;
  const n = BigInt(count);
  return (totalMinor * 2n + n) / (n * 2n);
}
