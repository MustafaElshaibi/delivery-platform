import { createHmac, timingSafeEqual } from 'node:crypto';

/**
 * Shared HMAC webhook signing helper (docs/payment-lifecycle.md §10 S1; used by S3). Header form
 * `t=<unix seconds>,v1=<hex HMAC-SHA256 of "<t>.<raw body>">`. The tolerance is mandatory and
 * bounded: a signature can never be accepted without a timestamp check (§5.1 step 2).
 */
export const WEBHOOK_TOLERANCE_MIN_SECONDS = 60;
export const WEBHOOK_TOLERANCE_MAX_SECONDS = 600;

const body = (payload: Uint8Array | string) =>
  typeof payload === 'string' ? Buffer.from(payload, 'utf8') : Buffer.from(payload);

export function signWebhookPayload(
  secret: string,
  timestampSeconds: number,
  payload: Uint8Array | string,
): string {
  const mac = createHmac('sha256', secret)
    .update(`${timestampSeconds}.`)
    .update(body(payload))
    .digest('hex');
  return `t=${timestampSeconds},v1=${mac}`;
}

export type WebhookVerification = 'VALID' | 'INVALID' | 'OUTSIDE_TOLERANCE';

export function verifyWebhookSignature(input: {
  payload: Uint8Array | string;
  signatureHeader: string;
  secret: string;
  toleranceSeconds: number;
  nowSeconds?: number;
}): WebhookVerification {
  if (
    !Number.isInteger(input.toleranceSeconds) ||
    input.toleranceSeconds < WEBHOOK_TOLERANCE_MIN_SECONDS ||
    input.toleranceSeconds > WEBHOOK_TOLERANCE_MAX_SECONDS ||
    !input.secret
  ) {
    return 'INVALID';
  }
  const parts = new Map(
    input.signatureHeader.split(',').map((p) => {
      const i = p.indexOf('=');
      return [p.slice(0, i).trim(), p.slice(i + 1).trim()] as const;
    }),
  );
  const t = Number(parts.get('t'));
  const v1 = parts.get('v1');
  if (!Number.isInteger(t) || t <= 0 || !v1 || !/^[0-9a-f]{64}$/.test(v1)) return 'INVALID';
  const expected = Buffer.from(
    signWebhookPayload(input.secret, t, input.payload).split('v1=')[1]!,
    'hex',
  );
  const given = Buffer.from(v1, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return 'INVALID';
  const now = input.nowSeconds ?? Math.floor(Date.now() / 1000);
  return Math.abs(now - t) > input.toleranceSeconds ? 'OUTSIDE_TOLERANCE' : 'VALID';
}
