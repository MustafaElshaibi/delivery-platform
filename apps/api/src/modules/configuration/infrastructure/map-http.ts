/** Longer than a healthy answer of a server on the same network; a map never holds a request up. */
const TIMEOUT_MS = 2500;
/** Larger than any route or result list of one country. */
const MAX_BYTES = 2_000_000;

/** One GET to our own map server. Throws on anything but a JSON answer with status 200. */
export async function getJson(base: string, path: string, query: Record<string, string>) {
  const url = new URL(base.replace(/\/+$/, '') + path);
  for (const [name, value] of Object.entries(query)) url.searchParams.set(name, value);
  const response = await fetch(url, {
    redirect: 'error',
    signal: AbortSignal.timeout(TIMEOUT_MS),
    headers: { Accept: 'application/json' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new MapServiceError(`HTTP_${response.status}`);
  }
  const text = await response.text();
  if (text.length > MAX_BYTES) throw new MapServiceError('TOO_LARGE');
  return JSON.parse(text) as unknown;
}

/** Its name goes to the log, so it says what went wrong and nothing about the place. */
export class MapServiceError extends Error {
  constructor(code: string) {
    super(code);
    this.name = `MapServiceError(${code})`;
  }
}
