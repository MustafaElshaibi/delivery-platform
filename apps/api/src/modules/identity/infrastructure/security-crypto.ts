import { createHash, randomBytes } from 'node:crypto';

/** 256-bit opaque token, URL-safe (refresh tokens). */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Lookup hash for high-entropy tokens (refresh tokens): SHA-256 is sufficient. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

// Shared with other modules (delivery PINs), so they live in common/.
export {
  constantTimeEqualHex,
  generateNumericCode,
  hmacCode,
} from '../../../common/security/codes.js';

export { decryptSecret, encryptSecret } from '../../../common/security/secret-box.js';
export { keyRing } from '../../../common/security/key-rings.js';
