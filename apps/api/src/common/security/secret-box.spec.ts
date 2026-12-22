import { createCipheriv, randomBytes } from 'node:crypto';
import { openFromOutbox, sealForOutbox } from './outbox-seal.js';
import {
  decryptSecret,
  encryptSecret,
  keyId,
  type KeyRing,
  SecretBoxError,
  secretState,
} from './secret-box.js';

const newKey = () => randomBytes(32).toString('base64');
const ring = (current: string, ...previous: string[]): KeyRing => ({
  purpose: 'mfa',
  current,
  previous,
});

/** A value as the releases before key ids wrote it. */
function oldFormat(keyBase64: string, plaintext: string): string {
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', Buffer.from(keyBase64, 'base64'), iv);
  const body = Buffer.concat([cipher.update(plaintext, 'utf8'), cipher.final()]);
  return ['v1', iv, cipher.getAuthTag(), body]
    .map((p) => (typeof p === 'string' ? p : p.toString('base64url')))
    .join('.');
}

function code(run: () => unknown): string {
  try {
    run();
  } catch (error) {
    expect(error).toBeInstanceOf(SecretBoxError);
    return (error as SecretBoxError).code;
  }
  throw new Error('expected a refusal');
}

describe('secret box', () => {
  const key = newKey();
  const sealed = encryptSecret(ring(key), 'a value');

  it('writes the key id and round-trips', () => {
    expect(sealed.split('.').slice(0, 2)).toEqual(['v2', keyId(key)]);
    expect(keyId(key)).toMatch(/^[0-9a-f]{16}$/);
    expect(decryptSecret(ring(key), sealed)).toBe('a value');
    expect(secretState(ring(key), sealed)).toBe('CURRENT');
  });

  it('writes with the current key and reads with a previous one', () => {
    const next = newKey();
    expect(decryptSecret(ring(next, key), sealed)).toBe('a value');
    expect(secretState(ring(next, key), sealed)).toBe('PREVIOUS_KEY');
    expect(encryptSecret(ring(next, key), 'x').split('.')[1]).toBe(keyId(next));
  });

  it('reads the old format with the current or a previous key', () => {
    const old = oldFormat(key, 'a value');
    expect(decryptSecret(ring(key), old)).toBe('a value');
    expect(secretState(ring(key), old)).toBe('LEGACY');
    expect(decryptSecret(ring(newKey(), newKey(), key), old)).toBe('a value');
    expect(secretState(ring(newKey(), key), old)).toBe('PREVIOUS_KEY');
    expect(code(() => decryptSecret(ring(newKey()), old))).toBe('SECRET_UNREADABLE');
  });

  it('refuses an unknown key id and a tampered one', () => {
    const other = newKey();
    expect(code(() => decryptSecret(ring(other), sealed))).toBe('SECRET_KEY_UNKNOWN');
    expect(secretState(ring(other), sealed)).toBe('UNREADABLE');
    const [version, , ...rest] = sealed.split('.');
    // Pointed at another configured key: the additional data no longer matches.
    const tampered = [version, keyId(other), ...rest].join('.');
    expect(code(() => decryptSecret(ring(key, other), tampered))).toBe('SECRET_UNREADABLE');
  });

  it('refuses a new value relabelled as the old format', () => {
    const [, , ...rest] = sealed.split('.');
    expect(code(() => decryptSecret(ring(key), ['v1', ...rest].join('.')))).toBe(
      'SECRET_UNREADABLE',
    );
  });

  it('refuses another purpose, even with the same key', () => {
    const other: KeyRing = { purpose: 'payout-details', current: key, previous: [] };
    expect(code(() => decryptSecret(other, sealed))).toBe('SECRET_UNREADABLE');
  });

  it('refuses a shortened authentication tag and unknown formats', () => {
    for (const value of [sealed, oldFormat(key, 'a value')]) {
      const parts = value.split('.');
      const at = parts.length - 2;
      parts[at] = Buffer.from(parts[at]!, 'base64url').subarray(0, 4).toString('base64url');
      expect(code(() => decryptSecret(ring(key), parts.join('.')))).toBe('SECRET_UNREADABLE');
    }
    for (const value of ['', 'plain text', 'v3.a.b.c.d', `${sealed}.extra`]) {
      expect(code(() => decryptSecret(ring(key), value))).toBe('SECRET_FORMAT_UNSUPPORTED');
    }
  });

  it('says nothing about the key or the value in its errors', () => {
    try {
      decryptSecret(ring(newKey()), sealed);
    } catch (error) {
      const text = `${(error as Error).message} ${JSON.stringify(error)}`;
      expect(text).not.toContain(key);
      expect(text).not.toContain(sealed.split('.')[4]);
    }
    expect.assertions(2);
  });
});

describe('outbox seal', () => {
  it('opens what a previous server secret sealed, only when it is listed', () => {
    const before = 'a'.repeat(32);
    const after = 'b'.repeat(32);
    const sealed = sealForOutbox(before, 'token');
    expect(openFromOutbox(after, sealed, [before])).toBe('token');
    expect(code(() => openFromOutbox(after, sealed))).toBe('SECRET_KEY_UNKNOWN');
  });
});
