import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { DomainError } from '../errors/domain-error.js';

/**
 * AES-256-GCM for values kept at rest, with key rotation (ASVS V11.2.2,
 * docs/runbooks/key-rotation.md).
 *
 * - Written: `v2.<key id>.<iv>.<tag>.<ciphertext>` (base64url). The additional data binds the
 *   format, the purpose and the key id.
 * - Still read: `v1.<iv>.<tag>.<ciphertext>`, written before key ids existed.
 *
 * Only the current key writes; previous keys are for reading. Errors carry a stable code and
 * never a key, a plaintext or a ciphertext.
 */
export type SecretPurpose = 'mfa' | 'communication-credentials' | 'payout-details' | 'outbox-seal';

export interface KeyRing {
  readonly purpose: SecretPurpose;
  /** Base64 of 32 bytes. Encrypts and decrypts. */
  readonly current: string;
  /** Base64 of 32 bytes each. Decrypt only. */
  readonly previous: readonly string[];
}

export type SecretBoxErrorCode =
  'SECRET_FORMAT_UNSUPPORTED' | 'SECRET_KEY_UNKNOWN' | 'SECRET_UNREADABLE';

export class SecretBoxError extends DomainError {
  constructor(code: SecretBoxErrorCode) {
    super('UNAVAILABLE', code, 'A stored value cannot be read with the configured keys.');
    this.name = 'SecretBoxError';
  }
}

/** A name for a key that says nothing about it, derived so that it cannot be configured wrongly. */
export function keyId(keyBase64: string): string {
  return createHmac('sha256', Buffer.from(keyBase64, 'base64'))
    .update('dp:secret-box:key-id:v1')
    .digest('hex')
    .slice(0, 16);
}

const additionalData = (purpose: SecretPurpose, id: string) => Buffer.from(`v2.${purpose}.${id}`);

export function encryptSecret(ring: KeyRing, plaintext: string): string {
  const id = keyId(ring.current);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(ring.current, 'base64'), iv);
  cipher.setAAD(additionalData(ring.purpose, id));
  const ciphertext = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v2', id, iv, cipher.getAuthTag(), ciphertext]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

export function decryptSecret(ring: KeyRing, payload: string): string {
  const parts = payload.split('.');
  const keys = [ring.current, ...ring.previous];
  if (parts[0] === 'v2' && parts.length === 5) {
    const [, id, iv, tag, ciphertext] = parts as [string, string, string, string, string];
    const key = keys.find((k) => keyId(k) === id);
    if (!key) throw new SecretBoxError('SECRET_KEY_UNKNOWN');
    return open(key, iv, tag, ciphertext, additionalData(ring.purpose, id));
  }
  if (parts[0] === 'v1' && parts.length === 4) {
    const [, iv, tag, ciphertext] = parts as [string, string, string, string];
    // No key id in this format: the authentication tag says which key it was.
    for (const key of keys) {
      try {
        return open(key, iv, tag, ciphertext);
      } catch {
        // Try the next key.
      }
    }
    throw new SecretBoxError('SECRET_UNREADABLE');
  }
  throw new SecretBoxError('SECRET_FORMAT_UNSUPPORTED');
}

/**
 * Where a stored value stands: `CURRENT` (current format and key), `LEGACY` (old format, current
 * key), `PREVIOUS_KEY` (needs a previous key) or `UNREADABLE`.
 */
export type SecretState = 'CURRENT' | 'LEGACY' | 'PREVIOUS_KEY' | 'UNREADABLE';

export function secretState(ring: KeyRing, payload: string): SecretState {
  try {
    decryptSecret({ ...ring, previous: [] }, payload);
    return payload.startsWith('v2.') ? 'CURRENT' : 'LEGACY';
  } catch {
    try {
      decryptSecret(ring, payload);
      return 'PREVIOUS_KEY';
    } catch {
      return 'UNREADABLE';
    }
  }
}

function open(
  keyBase64: string,
  iv: string,
  tag: string,
  ciphertext: string,
  aad?: Buffer,
): string {
  if (!iv || !tag || !ciphertext) throw new SecretBoxError('SECRET_FORMAT_UNSUPPORTED');
  try {
    const decipher = createDecipheriv(
      'aes-256-gcm',
      Buffer.from(keyBase64, 'base64'),
      Buffer.from(iv, 'base64url'),
      // Without the length, Node also accepts a tag cut down to 4 bytes.
      { authTagLength: 16 },
    );
    if (aad) decipher.setAAD(aad);
    decipher.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([
      decipher.update(Buffer.from(ciphertext, 'base64url')),
      decipher.final(),
    ]).toString('utf8');
  } catch {
    throw new SecretBoxError('SECRET_UNREADABLE');
  }
}
