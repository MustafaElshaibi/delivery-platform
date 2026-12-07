/**
 * Keyset pagination over a filter that no single table can answer (the admin directories): one
 * module pages its own rows by id, newest first (UUIDv7), and the others narrow each batch through
 * their public queries. Work per request is bounded; when the bound is reached the page may be
 * short, and the cursor continues from the last row looked at, so nothing is skipped or repeated.
 */
export interface ScanOptions {
  after?: string;
  limit: number;
  /** The next ids below `after`, newest first, at most `take`. */
  next: (after: string | undefined, take: number) => Promise<string[]>;
  /** The ids of the batch that pass the other filters. */
  keep: (ids: string[]) => Promise<ReadonlySet<string>>;
  batch?: number;
  maxBatches?: number;
}

export interface ScanPage {
  ids: string[];
  nextCursor: string | null;
}

export async function keysetScan(options: ScanOptions): Promise<ScanPage> {
  const { limit, batch = 200, maxBatches = 20 } = options;
  const ids: string[] = [];
  let after = options.after;
  for (let round = 0; round < maxBatches; round += 1) {
    const rows = await options.next(after, batch);
    const kept = rows.length ? await options.keep(rows) : new Set<string>();
    for (const id of rows) {
      if (!kept.has(id)) continue;
      if (ids.length === limit) return { ids, nextCursor: ids[limit - 1]! };
      ids.push(id);
    }
    if (rows.length < batch) return { ids, nextCursor: null };
    after = rows[rows.length - 1];
  }
  return { ids, nextCursor: after ?? null };
}
