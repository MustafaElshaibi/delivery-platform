import { describe, expect, it } from 'vitest';
import { fetchCsv, isEmptyReport } from '../../src/lib/ledger-report-view';

describe('ledger report states', () => {
  it('is empty only when every list of the answer is empty', () => {
    expect(isEmptyReport({ entries: [] })).toBe(true);
    expect(isEmptyReport({ account: {}, entries: [] })).toBe(true);
    expect(isEmptyReport({ items: [] })).toBe(true);
    expect(isEmptyReport({ accounts: [], entries: [] })).toBe(true);
    expect(isEmptyReport({ accounts: [{}], entries: [] })).toBe(false);
    expect(isEmptyReport({ items: [{}] })).toBe(false);
  });

  it('returns the file of a successful download', async () => {
    const result = await fetchCsv('/x', async () => new Response('a,b'));
    expect(result.ok && (await result.blob.text())).toBe('a,b');
  });

  it('carries the code of a refusal', async () => {
    const result = await fetchCsv('/x', async () =>
      Response.json({ error: { code: 'FORBIDDEN', message: 'No.' } }, { status: 403 }),
    );
    expect(result).toEqual({ ok: false, error: { code: 'FORBIDDEN', message: 'No.' } });
  });

  it('reports an answer without an error body, and a network failure', async () => {
    expect(await fetchCsv('/x', async () => new Response('bad', { status: 502 }))).toMatchObject({
      ok: false,
      error: { code: 'UNKNOWN_ERROR' },
    });
    expect(
      await fetchCsv('/x', async () => {
        throw new TypeError('offline');
      }),
    ).toMatchObject({ ok: false, error: { code: 'UNEXPECTED' } });
  });
});
