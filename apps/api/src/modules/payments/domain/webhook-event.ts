import type { ProviderObservation } from '../application/online-payments.service.js';

/**
 * The webhook inbox contract (ADR-0036 §5, T-PAYMENT-003). Pure: no NestJS, Prisma or SDK. Every
 * provider adapter supplies a verifier and a parser behind `WebhookEventAdapter`; nothing else in
 * the inbox knows a provider's signature scheme or payload shape.
 */

export type SignatureCheck = 'VALID' | 'INVALID' | 'OUTSIDE_TOLERANCE';

/** The only values a stored projection may hold: flat, short, scalar. */
export type ProjectionValue = string | number | boolean | null;
export type WebhookProjection = Record<string, ProjectionValue>;

/** What a verified body means, with every personal field already removed. */
export interface ParsedWebhookEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly livemode: boolean;
  readonly accountRef: string | null;
  readonly createdAt: Date | null;
  /** Allow-list projection (see `projectAllowed`). */
  readonly projection: WebhookProjection;
}

/** How to find the attempt an event is about: our own metadata first, then provider references. */
export interface WebhookMatch {
  readonly attemptId?: string;
  readonly providerSessionRef?: string;
  readonly providerPaymentRef?: string;
}

export type MappedWebhook =
  | {
      readonly kind: 'OBSERVATION';
      readonly match: WebhookMatch;
      readonly observation: Omit<ProviderObservation, 'source' | 'providerEventId'>;
    }
  /** A well-formed event this platform does not act on (stored for evidence). */
  | { readonly kind: 'IGNORED' };

export interface WebhookEventAdapter {
  readonly providerKey: string;
  /** Name of the request header that carries the signature. */
  readonly signatureHeader: string;
  /** Constant-time check of the exact raw bytes. Tolerance is mandatory and already bounded. */
  verify(input: {
    rawBody: Buffer;
    signatureHeader: string;
    secret: string;
    toleranceSeconds: number;
    nowSeconds?: number;
  }): SignatureCheck;
  /** Only called after `verify` returned VALID. Null: not an event this adapter understands. */
  parse(rawBody: Buffer): ParsedWebhookEvent | null;
  /** Pure mapping from a stored projection to an observation. Never calls the provider. */
  toObservation(event: {
    eventType: string;
    livemode: boolean;
    accountRef: string | null;
    projection: WebhookProjection;
  }): MappedWebhook;
}

/** Keys that may ever be stored (ids, status, amounts, currency, failure codes, metadata ids). */
export const PROJECTION_ALLOWED_KEYS = [
  'objectId',
  'sessionRef',
  'paymentRef',
  'refundRef',
  'status',
  'amountMinor',
  'currency',
  'feeMinor',
  'feeCurrency',
  'failureCode',
  'attemptId',
  'paymentId',
  'orderId',
  'marketId',
  'refundId',
] as const;
const ALLOWED = new Set<string>(PROJECTION_ALLOWED_KEYS);
const MAX_VALUE_LENGTH = 200;

/**
 * Keeps only allow-listed keys with short scalar values. Everything else (names, emails,
 * addresses, billing details, card data, free text) is dropped, never stored.
 */
export function projectAllowed(candidate: Record<string, unknown>): WebhookProjection {
  const out: WebhookProjection = {};
  for (const [key, value] of Object.entries(candidate)) {
    if (!ALLOWED.has(key)) continue;
    if (typeof value === 'string') {
      if (value.length <= MAX_VALUE_LENGTH) out[key] = value;
    } else if (typeof value === 'number' && Number.isFinite(value)) out[key] = value;
    else if (typeof value === 'boolean' || value === null) out[key] = value;
  }
  return out;
}

/** Retry delay after the n-th failed attempt: base · 2^(n-1), capped, with no randomness. */
export function webhookBackoffSeconds(
  attempts: number,
  baseSeconds: number,
  maxSeconds: number,
): number {
  const exponent = Math.min(Math.max(attempts - 1, 0), 30);
  return Math.min(maxSeconds, baseSeconds * 2 ** exponent);
}

/** A stable, sanitized one-line description of a processing error (never a stack or message). */
export function errorClass(error: unknown): string {
  if (error instanceof Error) return error.name.slice(0, 60).replace(/[^A-Za-z0-9_.-]/g, '_');
  return 'UnknownError';
}
