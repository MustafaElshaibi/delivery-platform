import { createHmac, timingSafeEqual } from 'node:crypto';

/** Compares two signatures in constant time (their length is not secret). */
export function sameText(a: string, b: string): boolean {
  const left = Buffer.from(a);
  const right = Buffer.from(b);
  return left.length === right.length && timingSafeEqual(left, right);
}

export const hmac = (
  algorithm: string,
  secret: string,
  data: string | Buffer,
  encoding: 'hex' | 'base64' | 'base64url',
) => createHmac(algorithm, secret).update(data).digest(encoding);

/** A JSON object, or null for anything else. */
export function jsonObject(text: string): Record<string, unknown> | null {
  try {
    return asObject(JSON.parse(text));
  } catch {
    return null;
  }
}

export const asObject = (value: unknown): Record<string, unknown> | null =>
  typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;

/** A provider message identifier: a short non-empty string. */
export const messageId = (value: unknown): string | undefined =>
  typeof value === 'string' && value.length > 0 && value.length <= 512 ? value : undefined;
