import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { keyRing } from '../../src/common/security/key-rings.js';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { APP_ENV } from '../../src/config/config.module.js';
import { type AppEnv, parseEnv } from '../../src/config/env.js';
import { AppModule } from '../../src/app.module.js';
import { PAYMENT_PROVIDER } from '../../src/modules/payments/application/payment-provider.token.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { WebhookApplyService } from '../../src/modules/payments/application/webhook-apply.service.js';
import { PaymentDeadlineService } from '../../src/modules/payments/payments.public.js';
import { RegistryStripeCredentials } from '../../src/modules/payments/infrastructure/stripe/stripe-credentials.db.js';
import { createStripeGateway } from '../../src/modules/payments/infrastructure/stripe/stripe-gateway.js';
import { StripePaymentAdapter } from '../../src/modules/payments/infrastructure/stripe/stripe-payment.adapter.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-PAYMENT-007: Stripe answers 409 while a first request with the same key is still running (for
 * example after it timed out on our side). Nothing may be recorded as refused. The real SDK runs
 * over a canned HTTP layer: no network, no key. The answer is the one a real test account gave.
 */
describe('Stripe 409 idempotency_key_in_use (real API, service and database)', () => {
  const SECRET = 'whsec_integration_secret_value';
  const run = randomUUID().slice(0, 8);
  const calls: { path: string; key: string; body: string }[] = [];
  /** Paths that answer 409 next. */
  const busy = new Set<string>();
  let app: INestApplication;
  let w: OnlineWorld;
  let configId: string;

  const answer = (status: number, json: unknown) => ({
    getStatusCode: () => status,
    getHeaders: () => ({ 'request-id': 'req_1' }),
    getRawResponse: () => ({}),
    toStream: () => null,
    toJSON: async () => json,
  });

  const httpClient = {
    getClientName: () => 'fake',
    makeRequest: async (
      _host: string,
      _port: string,
      path: string,
      _method: string,
      headers: Record<string, string>,
      body: string,
    ) => {
      calls.push({ path, key: headers['Idempotency-Key'] ?? '', body });
      if (busy.delete(path)) {
        return answer(409, {
          error: {
            type: 'invalid_request_error',
            code: 'idempotency_key_in_use',
            message: 'There is currently another in-progress request using this key.',
          },
        });
      }
      const p = new URLSearchParams(body);
      if (path === '/v1/checkout/sessions') {
        return answer(200, {
          id: `cs_test_${run}_${calls.length}`,
          object: 'checkout.session',
          url: 'https://checkout.stripe.test/c/pay/1',
          status: 'open',
          payment_status: 'unpaid',
          expires_at: Number(p.get('expires_at')),
          livemode: false,
          amount_total: Number(p.get('line_items[0][price_data][unit_amount]')),
          currency: p.get('line_items[0][price_data][currency]'),
          payment_intent: null,
          metadata: { attempt_id: p.get('metadata[attempt_id]') },
        });
      }
      throw new Error(`unexpected call ${path}`);
    },
  };

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'stripe';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    process.env.COMMUNICATION_CREDENTIALS_KEY = randomBytes(32).toString('base64');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PAYMENT_PROVIDER)
      .useFactory({
        inject: [PrismaService, APP_ENV],
        factory: (prisma: PrismaService, env: AppEnv) =>
          new StripePaymentAdapter(
            new RegistryStripeCredentials(prisma, keyRing(env, 'communication-credentials'), {
              warn: () => undefined,
            }),
            (key) => createStripeGateway(key, { httpClient: httpClient as never }),
            { nodeEnv: env.NODE_ENV, productionEnabled: false },
          ),
      })
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    w = await onlineWorld(app, { currency: 'USD' });
    await w.enableOnline({ route: false });
    const data = {
      enabled: true,
      encryptedCredentials: encryptSecret(
        {
          purpose: 'communication-credentials',
          current: process.env.COMMUNICATION_CREDENTIALS_KEY,
          previous: [],
        },
        JSON.stringify({
          secretKey: 'sk_test_integration_key_value',
          webhookSigningSecret: SECRET,
        }),
      ),
    };
    const config = await w.prisma.paymentProviderConfig.upsert({
      where: { providerKey_mode: { providerKey: 'stripe', mode: 'SANDBOX' } },
      update: data,
      create: { providerKey: 'stripe', mode: 'SANDBOX', ...data },
    });
    configId = config.id;
    await w.prisma.paymentProviderRoute.deleteMany({ where: { method: 'CARD' } });
    await w.prisma.paymentProviderRoute.create({
      data: { providerId: configId, method: 'CARD', priority: 0 },
    });
  });

  afterAll(async () => {
    await w.prisma.paymentProviderConfig.update({
      where: { id: configId },
      data: { enabled: false, encryptedCredentials: null },
    });
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
    delete process.env.COMMUNICATION_CREDENTIALS_KEY;
  });

  const attemptsOf = (orderId: string) =>
    w.prisma.paymentAttempt.findMany({ where: { payment: { orderId } } });
  const sentTo = (path: string, key: string) =>
    calls.filter((c) => c.path === path && c.key === key);

  it('a create answered 409 is UNKNOWN; the replay, same key and body, opens the one session', async () => {
    const { orderId, customer } = await w.placeOnline();
    busy.add('/v1/checkout/sessions');
    const first = await w.checkout(customer, orderId).expect(409);
    expect(first.body.error.code).toBe('PAYMENT_START_UNCERTAIN');
    const [unknown] = await attemptsOf(orderId);
    expect(unknown).toMatchObject({ status: 'UNKNOWN', providerSessionRef: null });

    await w.checkout(customer, orderId).expect(200);
    const attempts = await attemptsOf(orderId);
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ id: unknown!.id, status: 'REQUIRES_ACTION' });
    const sent = sentTo('/v1/checkout/sessions', unknown!.idempotencyKey);
    expect(sent).toHaveLength(2);
    expect(sent[1]!.body).toBe(sent[0]!.body);
  });

  it('a refund create answered 409 is UNKNOWN with its reserve kept, never refused', async () => {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const [attempt] = await attemptsOf(orderId);
    // A late capture on a cancelled order makes the platform owe a refund.
    const deadlines = app.get(PaymentDeadlineService);
    await w.ageWindow(orderId, 905);
    await deadlines.runDeadline(orderId);
    await w.ageWindow(orderId, 3600);
    await deadlines.runDeadline(orderId);
    const raw = JSON.stringify({
      id: `evt_${randomUUID()}`,
      object: 'event',
      type: 'checkout.session.completed',
      livemode: false,
      created: Math.floor(Date.now() / 1000),
      data: {
        object: {
          id: attempt!.providerSessionRef,
          payment_intent: `pi_${run}`,
          payment_status: 'paid',
          amount_total: Number(attempt!.amountMinor),
          currency: 'usd',
          metadata: {
            attempt_id: attempt!.id,
            payment_id: attempt!.paymentId,
            order_id: orderId,
            market_id: attempt!.marketId,
          },
        },
      },
    });
    await w
      .http()
      .post(`/api/v1/payments/webhooks/stripe/${configId}`)
      .set('content-type', 'application/json; charset=utf-8')
      .set(
        'stripe-signature',
        Stripe.webhooks.generateTestHeaderString({ payload: raw, secret: SECRET }),
      )
      .send(raw)
      .expect(200);
    const event = await w.prisma.paymentWebhookEvent.findFirstOrThrow({
      where: { providerConfigId: configId },
      orderBy: { receivedAt: 'desc' },
    });
    await w.prisma.$transaction((tx) => app.get(WebhookApplyService).process(tx, event.id));
    const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId } });

    busy.add('/v1/refunds');
    await app.get(RefundExecutionService).execute(refund.id);
    const after = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(after).toMatchObject({ status: 'UNKNOWN', providerRefundRef: null });
    expect(after.idempotencyKey).toBe(refund.idempotencyKey);
    expect(sentTo('/v1/refunds', refund.idempotencyKey)).toHaveLength(1);
    // A refund of an unapplied capture reserves on the attempt that took the money.
    const [captured] = await attemptsOf(orderId);
    expect(captured!.refundReservedMinor).toBe(refund.amountMinor);
    expect(
      await w.prisma.paymentReconciliationCase.count({
        where: { subjectId: refund.id, kind: 'REFUND_FAILED' },
      }),
    ).toBe(0);
  });
});
