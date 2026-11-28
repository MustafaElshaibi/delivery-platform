import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** Numeric code with a uniform distribution (OTPs, delivery PINs). */
export function generateNumericCode(digits = 6): string {
  return randomInt(0, 10 ** digits)
    .toString()
    .padStart(digits, '0');
}

/**
 * Low-entropy secrets (6-digit OTPs, recovery codes, delivery PINs) are HMAC'd with a server key
 * so a database leak alone does not allow offline brute force. `context` binds the code to its
 * owner (a challenge id, a confirmation id), so the same code never hashes the same way twice.
 */
export function hmacCode(secret: string, context: string, code: string): string {
  return createHmac('sha256', secret).update(`${context}:${code}`).digest('hex');
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}
