import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createHmac,
  randomBytes,
  randomInt,
  timingSafeEqual,
} from 'node:crypto';

/** 256-bit opaque token, URL-safe (refresh tokens). */
export function generateOpaqueToken(): string {
  return randomBytes(32).toString('base64url');
}

/** Lookup hash for high-entropy tokens (refresh tokens): SHA-256 is sufficient. */
export function sha256(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

/** Numeric OTP with a uniform distribution. */
export function generateNumericCode(digits = 6): string {
  return randomInt(0, 10 ** digits)
    .toString()
    .padStart(digits, '0');
}

/**
 * Low-entropy secrets (6-digit OTPs, recovery codes) are HMAC'd with a server key so a database
 * leak alone does not allow offline brute force. `context` binds the code to its challenge.
 */
export function hmacCode(secret: string, context: string, code: string): string {
  return createHmac('sha256', secret).update(`${context}:${code}`).digest('hex');
}

export function constantTimeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, 'hex');
  const right = Buffer.from(b, 'hex');
  return left.length === right.length && timingSafeEqual(left, right);
}

/** AES-256-GCM; output `v1.<iv>.<tag>.<ciphertext>` (base64url). Used for TOTP secrets. */
export function encryptSecret(keyBase64: string, plaintext: string): string {
  const key = Buffer.from(keyBase64, 'base64');
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), ciphertext]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(keyBase64: string, payload: string): string {
  const [version, iv, tag, ciphertext] = payload.split('.');
  if (version !== 'v1' || !iv || !tag || !ciphertext) {
    throw new Error('Unsupported secret format');
  }
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(keyBase64, 'base64'),
    Buffer.from(iv, 'base64url'),
  );
  decipher.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([
    decipher.update(Buffer.from(ciphertext, 'base64url')),
    decipher.final(),
  ]).toString('utf8');
}
