import { randomBytes } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { encryptSecret } from '../../../common/security/secret-box.js';
import type { AppEnv } from '../../../config/env.js';
import type { PrismaService } from '../../../platform/database/prisma.service.js';
import type { MarketQueries } from '../../geo/geo.public.js';
import type { ProviderAdapter } from '../domain/delivery.js';
import { MessageRouter } from './message-router.js';

describe('MessageRouter with unreadable credentials', () => {
  it('hands the adapter none and warns with the provider code only', async () => {
    const sealed = encryptSecret(
      {
        purpose: 'communication-credentials',
        current: randomBytes(32).toString('base64'),
        previous: [],
      },
      '{"token":"TOPSECRET"}',
    );
    const logged: unknown[] = [];
    const given: unknown[] = [];
    const adapter: ProviderAdapter = {
      key: 'fake',
      channels: ['EMAIL'],
      developmentOnly: false,
      send: (_message, credentials) => {
        given.push(credentials);
        return Promise.resolve({ outcome: 'REJECTED' });
      },
    };
    const router = new MessageRouter(
      {
        messageDeliveryAttempt: { create: () => Promise.resolve({}) },
      } as unknown as PrismaService,
      {
        NODE_ENV: 'test',
        COMMUNICATION_CREDENTIALS_KEY: randomBytes(32).toString('base64'),
        COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS: [],
      } as unknown as AppEnv,
      [adapter],
      { warn: (fields: unknown) => void logged.push(fields) } as unknown as PinoLogger,
      {} as MarketQueries,
    );

    await router.sendThrough({ code: 'mail-main', adapter: 'fake', encryptedCredentials: sealed }, {
      channel: 'EMAIL',
      target: 'a@example.test',
      referenceId: 'ref',
      code: '1',
    } as never);

    expect(given).toEqual([undefined]);
    expect(logged).toEqual([
      { purpose: 'communication-credentials', code: 'SECRET_KEY_UNKNOWN', provider: 'mail-main' },
    ]);
  });
});
