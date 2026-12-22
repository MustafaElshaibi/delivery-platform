import type { INestApplication } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { keyRing } from '../../src/common/security/key-rings.js';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PAYMENT_PROVIDER } from '../../src/modules/payments/application/payment-provider.token.js';
import { RegistryStripeCredentials } from '../../src/modules/payments/infrastructure/stripe/stripe-credentials.db.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

const silent = { warn: () => undefined };

describe('Stripe adapter registration (real API and PostgreSQL, no Stripe calls)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Auth;
  const path = '/api/v1/admin/payment-providers';
  const http = () => request(app.getHttpServer());
  const reset = async () => {
    await prisma.paymentProviderRoute.deleteMany();
    // Configs with attempts or webhook events are kept for life: retire them, delete the rest.
    await prisma.paymentProviderConfig.deleteMany({
      where: { attempts: { none: {} }, webhookEvents: { none: {} } },
    });
    const kept = await prisma.paymentProviderConfig.findMany({
      where: { NOT: { providerKey: { startsWith: 'retired-' } } },
      select: { id: true },
    });
    for (const c of kept) {
      await prisma.paymentProviderConfig.update({
        where: { id: c.id },
        data: { providerKey: `retired-${c.id}`, enabled: false },
      });
    }
  };
  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'stripe';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await reset();
    admin = await marketplace(app).superAdmin();
    await prisma.userSession.updateMany({ data: { recentAuthAt: new Date() } });
  });
  afterAll(async () => {
    await reset();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
  });

  it('registers stripe as a test-mode-only adapter', async () => {
    const adapter = app.get(PAYMENT_PROVIDER) as { key: string; testModeOnly: boolean } | null;
    expect(adapter).toMatchObject({ key: 'stripe', testModeOnly: true });
    const overview = await http().get(path).set(admin).expect(200);
    expect(overview.body.data.adapters).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'stripe' })]),
    );
  });

  it('refuses PRODUCTION mode and non-test keys, and never returns the key', async () => {
    const production = await http()
      .post(path)
      .set(admin)
      .send({ providerKey: 'stripe', mode: 'PRODUCTION' });
    expect(production.body.error.code).toBe('TEST_MODE_ONLY_ADAPTER');

    const made = await http()
      .post(path)
      .set(admin)
      .send({ providerKey: 'stripe', mode: 'SANDBOX' })
      .expect(201);
    const row = (made.body.data.providers as { id: string; providerKey: string }[]).find(
      (x) => x.providerKey === 'stripe',
    );
    const id = row!.id;
    for (const secretKey of ['sk_live_abcdefghijklmnop', 'rk_test_abcdefghijklmnop', 'nonsense']) {
      const refused = await http()
        .patch(`${path}/${id}`)
        .set(admin)
        .send({ credentials: { secretKey } });
      expect(refused.body.error.code).toBe('STRIPE_TEST_KEY_REQUIRED');
    }
    const key = 'sk_test_integration_key_value';
    const ok = await http()
      .patch(`${path}/${id}`)
      .set(admin)
      .send({ credentials: { secretKey: key } })
      .expect(200);
    expect(JSON.stringify(ok.body)).not.toContain(key);
    expect(
      (ok.body.data.providers as { id: string; hasCredentials: boolean }[]).find((x) => x.id === id)
        ?.hasCredentials,
    ).toBe(true);

    const env = app.get<AppEnv>(APP_ENV);
    const stored = await prisma.paymentProviderConfig.findUniqueOrThrow({ where: { id } });
    expect(stored.encryptedCredentials).not.toContain(key);
    const source = new RegistryStripeCredentials(
      prisma,
      keyRing(env, 'communication-credentials'),
      silent,
    );
    expect(await source.secretKey()).toBe(key);
    expect(await new RegistryStripeCredentials(prisma, undefined, silent).secretKey()).toBeNull();
  });

  it('guards Stripe webhook credentials: format, no silent drop on rotation, no account ref', async () => {
    const id = (
      await prisma.paymentProviderConfig.findFirstOrThrow({
        where: { providerKey: 'stripe', mode: 'SANDBOX' },
      })
    ).id; // left by the previous test
    const secretKey = 'sk_test_integration_key_value';
    const replace = (credentials: Record<string, string>) =>
      http().patch(`${path}/${id}`).set(admin).send({ credentials });
    for (const webhookSigningSecret of ['whsec_short', 'notwhsec_aaaaaaaaaaaaaaaaaaaa']) {
      const refused = await replace({ secretKey, webhookSigningSecret });
      expect(refused.body.error.code).toBe('STRIPE_WEBHOOK_SECRET_INVALID');
    }
    const refusedAccount = await replace({
      secretKey,
      webhookSigningSecret: 'whsec_aaaaaaaaaaaaaaaaaaaa',
      expectedAccountRef: 'acct_1',
    });
    expect(refusedAccount.body.error.code).toBe('STRIPE_ACCOUNT_REF_UNSUPPORTED');

    await replace({ secretKey }).expect(200); // nothing to preserve yet
    await replace({ secretKey, webhookSigningSecret: 'whsec_aaaaaaaaaaaaaaaaaaaa' }).expect(200);
    const dropped = await replace({ secretKey: 'sk_test_rotated_key_value_1' });
    expect(dropped.body.error.code).toBe('STRIPE_WEBHOOK_SECRET_REQUIRED');
    await replace({
      secretKey: 'sk_test_rotated_key_value_1',
      webhookSigningSecret: 'whsec_bbbbbbbbbbbbbbbbbbbb',
    }).expect(200);
    const env = app.get<AppEnv>(APP_ENV);
    const source = new RegistryStripeCredentials(
      prisma,
      keyRing(env, 'communication-credentials'),
      silent,
    );
    expect(await source.webhookSigningSecret()).toBe('whsec_bbbbbbbbbbbbbbbbbbbb');
  });

  it('replaces unreadable saved credentials only with the full set', async () => {
    const id = (
      await prisma.paymentProviderConfig.findFirstOrThrow({
        where: { providerKey: 'stripe', mode: 'SANDBOX' },
      })
    ).id;
    const lost = encryptSecret(
      {
        purpose: 'communication-credentials',
        current: randomBytes(32).toString('base64'),
        previous: [],
      },
      '{"secretKey":"sk_test_lost_value_000","webhookSigningSecret":"whsec_lost_value_00000000"}',
    );
    await prisma.paymentProviderConfig.update({
      where: { id },
      data: { encryptedCredentials: lost },
    });
    const replace = (credentials: Record<string, string>) =>
      http().patch(`${path}/${id}`).set(admin).send({ credentials });
    const secretKey = 'sk_test_entered_again_value';

    const partial = await replace({ secretKey });
    expect(partial.status).toBe(400);
    expect(partial.body.error.code).toBe('STORED_CREDENTIALS_UNREADABLE');
    const stored = await prisma.paymentProviderConfig.findUniqueOrThrow({ where: { id } });
    expect(stored.encryptedCredentials).toBe(lost);

    await replace({ secretKey, webhookSigningSecret: 'whsec_cccccccccccccccccccc' }).expect(200);
    const env = app.get<AppEnv>(APP_ENV);
    const source = new RegistryStripeCredentials(
      prisma,
      keyRing(env, 'communication-credentials'),
      silent,
    );
    expect(await source.secretKey()).toBe(secretKey);
    expect(await source.webhookSigningSecret()).toBe('whsec_cccccccccccccccccccc');
  });
});
