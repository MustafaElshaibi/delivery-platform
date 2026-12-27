/**
 * Staff search terms (`?q=`) are names, emails and phone numbers: never logged (AGENTS.md §6),
 * and neither is a position (`lat`, `lng`).
 * Applied to pino-http's serialized request, which carries both the URL and the parsed query.
 */
export function redactSearch<T extends { url?: string; query?: unknown }>(req: T): T {
  if (req.url)
    req.url = req.url.replace(/([?&](?:q|lat|lng|hub\.verify_token)=)[^&]*/g, '$1[REDACTED]');
  const query = req.query as Record<string, unknown> | undefined;
  for (const key of ['q', 'lat', 'lng', 'hub.verify_token']) {
    const current = req.query as Record<string, unknown> | undefined;
    if (query && key in query) req.query = { ...current, [key]: '[REDACTED]' };
  }
  return req;
}
