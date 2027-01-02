import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
import request from 'supertest';
import { AppModule } from '../../src/app.module.js';
import { keyRing } from '../../src/common/security/key-rings.js';
import { APP_ENV } from '../../src/config/config.module.js';
import { type AppEnv, parseEnv } from '../../src/config/env.js';
import { PAYMENT_PROVIDER } from '../../src/modules/payments/application/payment-provider.token.js';
import { RegistryStripeCredentials } from '../../src/modules/payments/infrastructure/stripe/stripe-credentials.db.js';
import { StripeGatewayStub } from '../../src/modules/payments/infrastructure/stripe/stripe-gateway.stub.js';
import { StripePaymentAdapter } from '../../src/modules/payments/infrastructure/stripe/stripe-payment.adapter.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** The staff "Test connection" button for Stripe. Stripe itself is the stub: no network, no key. */
describe('Stripe connection test (real API and PostgreSQL; no Stripe calls)', () => {
  const path = '/api/v1/admin/payment-providers';
  const stub = new StripeGatewayStub();
  const keys: string[] = [];
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Auth;
  let id: string;
  const http = () => request(app.getHttpServer());
  const save = (name: string) =>
    http()
      .patch(`${path}/${id}`)
      .set(admin)
      .send({
        credentials: {
          secretKey: `sk_test_${name}_key_value`,
          webhookSigningSecret: 'whsec_connection_test_secret',
        },
      })
      .expect(200);
  const test = async () =>
    (await http().post(`${path}/${id}/test-connection`).set(admin).expect(200)).body.data;
  const stored = () => prisma.paymentProviderConfig.findUniqueOrThrow({ where: { id } });

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'stripe';
    process.env.COMMUNICATION_CREDENTIALS_KEY = randomBytes(32).toString('base64');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PAYMENT_PROVIDER)
      .useFactory({
        inject: [PrismaService, APP_ENV],
        factory: (db: PrismaService, env: AppEnv) =>
          new StripePaymentAdapter(
            new RegistryStripeCredentials(db, keyRing(env, 'communication-credentials'), {
              warn: () => undefined,
            }),
            (key) => {
              keys.push(key);
              return stub;
            },
            { nodeEnv: env.NODE_ENV, productionEnabled: false },
          ),
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    prisma = app.get(PrismaService);
    const config = await prisma.paymentProviderConfig.upsert({
      where: { providerKey_mode: { providerKey: 'stripe', mode: 'SANDBOX' } },
      update: { encryptedCredentials: null, healthStatus: 'UNTESTED', lastTestAt: null },
      create: { providerKey: 'stripe', mode: 'SANDBOX' },
    });
    id = config.id;
  });

  // The limit is 5 tests an hour for one person, and audit rows cannot be deleted.
  beforeEach(async () => {
    admin = await marketplace(app).superAdmin();
  });

  afterAll(async () => {
    await prisma.paymentProviderConfig.update({
      where: { id },
      data: {
        enabled: false,
        encryptedCredentials: null,
        healthStatus: 'UNTESTED',
        lastTestAt: null,
      },
    });
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.COMMUNICATION_CREDENTIALS_KEY;
  });

  it('says why: no key, accepted, refused, or no answer', async () => {
    expect(await test()).toEqual({ status: 'FAILING', result: 'CREDENTIALS_MISSING' });
    expect(stub.calls).toEqual([]);

    await save('first');
    expect(await test()).toEqual({ status: 'HEALTHY', result: 'OK' });
    expect(keys.at(-1)).toBe('sk_test_first_key_value');
    expect(await stored()).toMatchObject({ healthStatus: 'HEALTHY', lastTestAt: expect.any(Date) });

    stub.failNext('balance', 'authentication');
    expect(await test()).toEqual({ status: 'FAILING', result: 'CREDENTIALS_REFUSED' });
    expect((await stored()).healthStatus).toBe('FAILING');

    stub.failNext('balance', 'connection');
    expect(await test()).toEqual({ status: 'UNTESTED', result: 'UNAVAILABLE' });
    expect((await stored()).healthStatus).toBe('UNTESTED');
  });

  it('forgets the last result when the keys are replaced, and only then', async () => {
    await save('second');
    await test();
    await http().patch(`${path}/${id}`).set(admin).send({ enabled: true }).expect(200);
    expect((await stored()).healthStatus).toBe('HEALTHY');
    await save('third');
    expect(await stored()).toMatchObject({ healthStatus: 'UNTESTED', lastTestAt: null });
  });

  it('does not pass keys that were saved while the old ones were tested', async () => {
    await save('old');
    const answer = stub.retrieveBalance.bind(stub);
    stub.retrieveBalance = async () => {
      await save('new');
      return answer();
    };
    expect((await test()).result).toBe('OK');
    stub.retrieveBalance = answer;
    expect(await stored()).toMatchObject({ healthStatus: 'UNTESTED', lastTestAt: null });
  });
});
