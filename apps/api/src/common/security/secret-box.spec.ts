import { randomBytes } from 'node:crypto';
import { decryptSecret, encryptSecret } from './secret-box.js';

const key = randomBytes(32).toString('base64');

describe('secret box', () => {
  it('round-trips and refuses another key', () => {
    const sealed = encryptSecret(key, 'a value');
    expect(decryptSecret(key, sealed)).toBe('a value');
    expect(() => decryptSecret(randomBytes(32).toString('base64'), sealed)).toThrow();
  });

  it('refuses a shortened authentication tag', () => {
    const [version, iv, tag, body] = encryptSecret(key, 'a value').split('.');
    const short = Buffer.from(tag!, 'base64url').subarray(0, 4).toString('base64url');
    expect(() => decryptSecret(key, [version, iv, short, body].join('.'))).toThrow();
  });
});
