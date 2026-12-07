/**
 * Staff search terms (`?q=`) are names, emails and phone numbers: never logged (AGENTS.md §6).
 * Applied to pino-http's serialized request, which carries both the URL and the parsed query.
 */
export function redactSearch<T extends { url?: string; query?: unknown }>(req: T): T {
  if (req.url) req.url = req.url.replace(/([?&]q=)[^&]*/g, '$1[REDACTED]');
  const query = req.query as Record<string, unknown> | undefined;
  if (query && 'q' in query) req.query = { ...query, q: '[REDACTED]' };
  return req;
}
