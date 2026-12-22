import { randomBytes } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { encryptSecret } from '../../../common/security/secret-box.js';
import type { AppEnv } from '../../../config/env.js';
import type { PrismaService } from '../../../platform/database/prisma.service.js';
import type { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import type { PolicyResolver } from '../../configuration/configuration.public.js';
import { WebhookInboxService } from './webhook-inbox.service.js';
import type { WebhookVerifierRegistry } from './webhook-verifier.registry.js';

describe('WebhookInboxService with unreadable credentials', () => {
  it('still refuses the webhook, and warns with the row id and provider only', async () => {
    const sealed = encryptSecret(
      {
        purpose: 'communication-credentials',
        current: randomBytes(32).toString('base64'),
        previous: [],
      },
      '{"webhookSigningSecret":"whsec_TOPSECRET"}',
    );
    const logged: unknown[] = [];
    const inbox = new WebhookInboxService(
      {
        paymentProviderConfig: {
          findUnique: () =>
            Promise.resolve({
              id: 'row-1',
              providerKey: 'fake',
              mode: 'SANDBOX',
              encryptedCredentials: sealed,
            }),
        },
      } as unknown as PrismaService,
      { get: () => ({}) } as unknown as WebhookVerifierRegistry,
      {} as PolicyResolver,
      {} as OutboxWriter,
      {
        setContext: () => undefined,
        warn: (fields: unknown) => void logged.push(fields),
      } as unknown as PinoLogger,
      {
        PAYMENT_WEBHOOK_MAX_BYTES: 1024,
        COMMUNICATION_CREDENTIALS_KEY: randomBytes(32).toString('base64'),
        COMMUNICATION_CREDENTIALS_PREVIOUS_KEYS: [],
      } as unknown as AppEnv,
    );

    await expect(
      inbox.receive({
        providerKey: 'fake',
        configId: 'row-1',
        rawBody: Buffer.from('{}'),
        signatureOf: () => 'signature',
      }),
    ).rejects.toMatchObject({ message: 'The webhook was not accepted.' });

    expect(logged).toEqual([
      {
        purpose: 'communication-credentials',
        code: 'SECRET_KEY_UNKNOWN',
        rowId: 'row-1',
        provider: 'fake',
      },
      { configId: 'row-1', reason: 'NO_SECRET' },
    ]);
    expect(JSON.stringify(logged)).not.toMatch(/TOPSECRET|v2\./);
  });
});
