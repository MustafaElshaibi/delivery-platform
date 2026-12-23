import {
  compareFeedKeys,
  decodeFeedCursor,
  encodeFeedCursor,
  FEED_CURSOR_MINUTES,
  feedInstant,
} from './store-feed.js';

const id = (n: number) => `00000000-0000-7000-8000-00000000000${n}`;

describe('store list order and cursor (T-MOBILE-010)', () => {
  it('orders open first, then nearest, then id', () => {
    const keys = [
      { open: false, meters: 1, id: id(1) },
      { open: true, meters: 500, id: id(2) },
      { open: true, meters: 20, id: id(4) },
      { open: true, meters: 20, id: id(3) },
    ];
    expect(keys.sort(compareFeedKeys).map((k) => k.id)).toEqual([id(3), id(4), id(2), id(1)]);
  });

  it('round-trips its cursor and refuses anything else', () => {
    const cursor = { at: new Date('2026-12-23T10:00:00Z'), open: true, meters: 42, id: id(1) };
    expect(decodeFeedCursor(encodeFeedCursor(cursor))).toEqual(cursor);
    for (const bad of ['', 'x', Buffer.from('1|2|3|4').toString('base64url'), id(1)]) {
      expect(decodeFeedCursor(bad)).toBeNull();
    }
  });

  it('judges open at the first page’s time, unless that is old or in the future', () => {
    const now = new Date('2026-12-23T10:00:00Z');
    const cursor = (minutesAgo: number) => ({
      at: new Date(now.getTime() - minutesAgo * 60_000),
      open: true,
      meters: 0,
      id: id(1),
    });
    expect(feedInstant(null, now)).toBe(now);
    expect(feedInstant(cursor(1), now)).toEqual(cursor(1).at);
    expect(feedInstant(cursor(FEED_CURSOR_MINUTES + 1), now)).toBe(now);
    expect(feedInstant(cursor(-1), now)).toBe(now);
  });
});
