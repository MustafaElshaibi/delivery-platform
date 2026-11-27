/**
 * Courier cash reconciliation (T-SETTLEMENT-003; D-012: remittance daily by default, configurable).
 * Pure: no I/O.
 */

/**
 * When the oldest cash a courier still holds was collected, first in first out: what left their
 * hand (handed in, or declared short) is taken from the oldest collections first. Null when they
 * hold nothing.
 */
export function oldestHeldAt(
  collections: readonly { amountMinor: bigint; at: Date }[],
  leftHandMinor: bigint,
): Date | null {
  const sorted = [...collections].sort((a, b) => a.at.getTime() - b.at.getTime());
  let cumulative = 0n;
  for (const c of sorted) {
    if (c.amountMinor <= 0n) continue;
    cumulative += c.amountMinor;
    if (cumulative > leftHandMinor) return c.at;
  }
  return null;
}

/** Overdue: some cash has been held longer than the policy allows. */
export function isOverdue(oldest: Date | null, now: Date, dueAfterHours: number): boolean {
  return oldest !== null && now.getTime() - oldest.getTime() > dueAfterHours * 3_600_000;
}

/** The calendar date (YYYY-MM-DD) of an instant in an IANA time zone. */
export function localDate(at: Date, timeZone: string): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(at);
  const get = (type: string) => parts.find((p) => p.type === type)!.value;
  return `${get('year')}-${get('month')}-${get('day')}`;
}

/**
 * The local business day a daily run closes: the day before "now" in the courier's city. Running
 * any time on day D+1 closes day D, so a run every hour writes each day once (unique key).
 */
export function dayToClose(now: Date, timeZone: string): string {
  const today = localDate(now, timeZone);
  const d = new Date(`${today}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() - 1);
  return d.toISOString().slice(0, 10);
}
