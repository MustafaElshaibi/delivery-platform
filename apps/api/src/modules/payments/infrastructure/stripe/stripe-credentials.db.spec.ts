import { randomBytes } from 'node:crypto';
import { encryptSecret, type KeyRing } from '../../../../common/security/secret-box.js';
import type { PrismaService } from '../../../../platform/database/prisma.service.js';
import { RegistryStripeCredentials } from './stripe-credentials.db.js';

const ring = (): KeyRing => ({
  purpose: 'communication-credentials',
  current: randomBytes(32).toString('base64'),
  previous: [],
});

describe('RegistryStripeCredentials with an unreadable value', () => {
  const written = ring();
  const sealed = encryptSecret(written, '{"secretKey":"sk_test_TOPSECRET"}');
  const source = (keys: KeyRing | undefined, value: string) => {
    const logged: unknown[] = [];
    const prisma = {
      paymentProviderConfig: {
        findUnique: () => Promise.resolve({ id: 'row-1', encryptedCredentials: value }),
      },
    } as unknown as PrismaService;
    const credentials = new RegistryStripeCredentials(prisma, keys, {
      warn: (fields) => void logged.push(fields),
    });
    return { credentials, logged };
  };

  it.each([
    ['another key', ring(), sealed, 'SECRET_KEY_UNKNOWN'],
    ['no key', undefined, sealed, 'SECRET_KEY_MISSING'],
    [
      'content that is not JSON',
      written,
      encryptSecret(written, 'TOPSECRET'),
      'SECRET_CONTENT_INVALID',
    ],
  ])('refuses and warns with %s', async (_case, keys, value, code) => {
    const { credentials, logged } = source(keys, value);
    expect(await credentials.secretKey()).toBeNull();
    expect(logged).toEqual([
      { purpose: 'communication-credentials', code, rowId: 'row-1', provider: 'stripe' },
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/TOPSECRET|v2\./);
  });
});
