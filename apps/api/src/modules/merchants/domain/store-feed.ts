/**
 * The order and paging of the customer's store list (T-MOBILE-010). Framework-free.
 * Open branches first, then nearest, then id: a total order, so pages neither gap nor repeat.
 */
export interface FeedKey {
  open: boolean;
  /** Whole metres, from the point the customer is allowed to know (rounded where hidden). */
  meters: number;
  id: string;
}

/** Where the next page starts, and the moment the first page judged "open" at. */
export interface FeedCursor extends FeedKey {
  at: Date;
}

/** A cursor older than this is re-judged at the current time. */
export const FEED_CURSOR_MINUTES = 15;

export function compareFeedKeys(a: FeedKey, b: FeedKey): number {
  if (a.open !== b.open) return a.open ? -1 : 1;
  if (a.meters !== b.meters) return a.meters - b.meters;
  return a.id < b.id ? -1 : a.id > b.id ? 1 : 0;
}

export function encodeFeedCursor(c: FeedCursor): string {
  return Buffer.from(`${c.at.getTime()}|${c.open ? 1 : 0}|${c.meters}|${c.id}`).toString(
    'base64url',
  );
}

const CURSOR = /^(\d{1,15})\|([01])\|(\d{1,9})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** Null for anything this service did not write. */
export function decodeFeedCursor(cursor: string): FeedCursor | null {
  const match = CURSOR.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match) return null;
  const at = new Date(Number(match[1]));
  if (Number.isNaN(at.getTime())) return null;
  return { at, open: match[2] === '1', meters: Number(match[3]), id: match[4]! };
}

/** The moment to judge "open" at: the first page's, unless it is too old or not past. */
export function feedInstant(cursor: FeedCursor | null, now: Date): Date {
  if (!cursor) return now;
  const age = now.getTime() - cursor.at.getTime();
  return age >= 0 && age <= FEED_CURSOR_MINUTES * 60_000 ? cursor.at : now;
}
