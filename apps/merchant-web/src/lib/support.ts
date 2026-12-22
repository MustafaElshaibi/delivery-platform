/** Pure helpers of the merchant's support pages (T-SUPPORT-002, ADR-0040). */

export const TICKET_CATEGORIES = [
  'ORDER',
  'DELIVERY',
  'PAYMENT',
  'ACCOUNT',
  'MERCHANT',
  'COURIER',
  'OTHER',
] as const;
export type TicketCategory = (typeof TICKET_CATEGORIES)[number];

export const SUBJECT_MIN = 3;
export const SUBJECT_MAX = 140;
export const BODY_MAX = 4000;

/** The server counts trimmed text in code points, not in UTF-16 units. */
export const textLength = (text: string): number => [...text.trim()].length;

export const validSubject = (text: string): boolean => {
  const n = textLength(text);
  return n >= SUBJECT_MIN && n <= SUBJECT_MAX;
};

export const validBody = (text: string): boolean => {
  const n = textLength(text);
  return n >= 1 && n <= BODY_MAX;
};

export function ticketTone(status: string): 'green' | 'amber' | 'slate' {
  if (status === 'WAITING_REQUESTER') return 'amber';
  return status === 'RESOLVED' ? 'green' : 'slate';
}

/** The Idempotency-Key of one attempt: the same for the same content, so a retry replays. */
export interface Attempt {
  content: string;
  key: string;
}

export function attemptFor(
  previous: Attempt | null,
  parts: readonly string[],
  newKey: () => string,
): Attempt {
  const content = JSON.stringify(parts.map((p) => p.trim()));
  return previous?.content === content ? previous : { content, key: newKey() };
}

/** A live notification for this portal about a support ticket. */
export function isSupportNotification(payload: unknown): boolean {
  const p = (payload ?? {}) as { app?: unknown; type?: unknown };
  return p.app === 'MERCHANT_WEB' && typeof p.type === 'string' && p.type.startsWith('SUPPORT_');
}
