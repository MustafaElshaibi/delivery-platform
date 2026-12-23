import { encodeFeedCursor } from './store-feed.js';
import {
  compareSearchKeys,
  decodeSearchCursor,
  encodeSearchCursor,
  type SearchKey,
} from './store-search.js';

const key = (id: string, open: boolean, rank: 0 | 1 | 2 | 3, meters: number): SearchKey => ({
  id,
  open,
  rank,
  meters,
});

describe('search result order', () => {
  it('is open first, then match quality, then nearest, then id', () => {
    const keys = [
      key('e', false, 0, 1),
      key('g', true, 3, 0),
      key('d', true, 2, 1),
      key('c', true, 1, 1),
      key('b', true, 0, 900),
      key('a', true, 0, 900),
      key('f', true, 0, 5),
    ];
    expect(keys.sort(compareSearchKeys).map((k) => k.id)).toEqual([
      'f',
      'a',
      'b',
      'c',
      'd',
      'g',
      'e',
    ]);
  });

  it('reads back its own cursor and no other', () => {
    const cursor = {
      ...key('01920000-0000-7000-8000-000000000001', true, 3, 41),
      at: new Date(1_800_000_000_000),
    };
    expect(decodeSearchCursor(encodeSearchCursor(cursor))).toEqual(cursor);
    expect(decodeSearchCursor(encodeFeedCursor(cursor))).toBeNull();
    expect(decodeSearchCursor('nonsense')).toBeNull();
  });
});
