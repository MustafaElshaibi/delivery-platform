import { randomUUID } from 'node:crypto';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { trace } from '@opentelemetry/api';

export const REQUEST_ID_HEADER = 'x-request-id';

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

type RequestWithId = IncomingMessage & { id?: unknown };

/**
 * Accepts an inbound request ID only if it is a well-formed UUID (prevents log injection and
 * unbounded header values); otherwise generates one. Echoes it on the response.
 */
export function requestIdMiddleware(
  req: RequestWithId,
  res: ServerResponse,
  next: () => void,
): void {
  const inbound = req.headers[REQUEST_ID_HEADER];
  const id = typeof inbound === 'string' && UUID_PATTERN.test(inbound) ? inbound : randomUUID();
  req.id = id;
  res.setHeader(REQUEST_ID_HEADER, id);
  trace.getActiveSpan()?.setAttribute('app.request_id', id);
  next();
}

export function getRequestId(req: unknown): string | undefined {
  const id = (req as RequestWithId | undefined)?.id;
  return typeof id === 'string' ? id : undefined;
}
