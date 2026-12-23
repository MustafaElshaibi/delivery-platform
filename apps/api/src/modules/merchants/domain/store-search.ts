/**
 * The order and paging of search results (T-CATALOG-006). Framework-free.
 * Open branches first, then the quality of the match, then nearest, then id: a total order.
 */
import { compareFeedKeys, type FeedKey } from './store-feed.js';

/**
 * 0: a store name starts with the text; 1: it contains every word; 2: a product's name does;
 * 3: only with a product's description.
 */
export type MatchRank = 0 | 1 | 2 | 3;

export interface SearchKey extends FeedKey {
  rank: MatchRank;
}

export interface SearchCursor extends SearchKey {
  at: Date;
}

export function compareSearchKeys(a: SearchKey, b: SearchKey): number {
  if (a.open !== b.open || a.rank === b.rank) return compareFeedKeys(a, b);
  return a.rank - b.rank;
}

export function encodeSearchCursor(c: SearchCursor): string {
  return Buffer.from(
    `s|${c.at.getTime()}|${c.open ? 1 : 0}|${c.rank}|${c.meters}|${c.id}`,
  ).toString('base64url');
}

const CURSOR =
  /^s\|(\d{1,15})\|([01])\|([0-3])\|(\d{1,9})\|([0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;

/** Null for anything this service did not write (a store-list cursor included). */
export function decodeSearchCursor(cursor: string): SearchCursor | null {
  const match = CURSOR.exec(Buffer.from(cursor, 'base64url').toString('utf8'));
  if (!match) return null;
  const at = new Date(Number(match[1]));
  if (Number.isNaN(at.getTime())) return null;
  return {
    at,
    open: match[2] === '1',
    rank: Number(match[3]) as MatchRank,
    meters: Number(match[4]),
    id: match[5]!,
  };
}
