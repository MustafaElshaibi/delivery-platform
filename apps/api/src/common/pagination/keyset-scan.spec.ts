import { keysetScan } from './keyset-scan.js';

// Ids "9".."1", newest first.
const all = ['9', '8', '7', '6', '5', '4', '3', '2', '1'];
const next = async (after: string | undefined, take: number) =>
  all.filter((id) => after === undefined || id < after).slice(0, take);
const keepOdd = async (ids: string[]) => new Set(ids.filter((id) => Number(id) % 2 === 1));

async function walk(limit: number, batch: number, maxBatches: number) {
  const seen: string[] = [];
  let after: string | undefined;
  for (let guard = 0; guard < 20; guard += 1) {
    const page = await keysetScan({ after, limit, batch, maxBatches, next, keep: keepOdd });
    expect(page.ids.length).toBeLessThanOrEqual(limit);
    seen.push(...page.ids);
    if (!page.nextCursor) return seen;
    after = page.nextCursor;
  }
  throw new Error('never ended');
}

describe('keysetScan', () => {
  it.each([
    [1, 2, 20],
    [2, 3, 20],
    [5, 2, 20],
    [50, 200, 20],
    [3, 2, 1],
  ])('returns every match once (limit %i, batch %i, rounds %i)', async (limit, batch, rounds) => {
    await expect(walk(limit, batch, rounds)).resolves.toEqual(['9', '7', '5', '3', '1']);
  });

  it('continues from the last row looked at when the work bound is reached', async () => {
    const page = await keysetScan({
      limit: 5,
      batch: 2,
      maxBatches: 1,
      next,
      keep: async () => new Set<string>(),
    });
    expect(page).toEqual({ ids: [], nextCursor: '8' });
  });

  it('gives no cursor when the last match fills the page', async () => {
    const page = await keysetScan({ limit: 5, next, keep: keepOdd });
    expect(page.nextCursor).toBeNull();
  });
});
