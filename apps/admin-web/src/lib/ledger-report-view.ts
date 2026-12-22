/** Pure parts of the `/ledger-reports` states: "nothing to show" and a CSV download that can fail. */

/** True when the report came back with no line at all (a party statement lists its accounts). */
export function isEmptyReport(data: object): boolean {
  const lists = ['entries', 'items', 'accounts'].flatMap((key) => {
    const value = (data as Record<string, unknown>)[key];
    return Array.isArray(value) ? [value] : [];
  });
  // An account statement has one `account`, not a list: its entries alone decide.
  return lists.length > 0 && lists.every((list) => list.length === 0);
}

export type CsvDownload =
  { ok: true; blob: Blob } | { ok: false; error: { code: string; message: string } };

/** Reads the CSV route's answer; a refusal or a failure carries the API's error code. */
export async function fetchCsv(
  url: string,
  fetcher: (url: string) => Promise<Response> = (u) => fetch(u),
): Promise<CsvDownload> {
  try {
    const response = await fetcher(url);
    if (response.ok) return { ok: true, blob: await response.blob() };
    const body = (await response.json().catch(() => null)) as {
      error?: { code?: unknown; message?: unknown };
    } | null;
    const { code, message } = body?.error ?? {};
    return {
      ok: false,
      error: {
        code: typeof code === 'string' ? code : 'UNKNOWN_ERROR',
        message: typeof message === 'string' ? message : 'The request failed.',
      },
    };
  } catch {
    return { ok: false, error: { code: 'UNEXPECTED', message: 'The request failed.' } };
  }
}
