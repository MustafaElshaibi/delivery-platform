import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes } from 'node:crypto';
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
import {
  assertTestAccount,
  eventually,
  liveHttpClient,
  liveStripeClient,
  liveStripeKey,
} from '../../src/modules/payments/infrastructure/stripe/stripe-live.support.js';
import { StripePaymentAdapter } from '../../src/modules/payments/infrastructure/stripe/stripe-payment.adapter.js';
import { WebhookApplyHandler } from '../../src/modules/payments/infrastructure/webhook-apply.handler.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-PAYMENT-007, live: REAL Stripe test-mode objects and REAL Stripe events, through our webhook
 * route and inbox against real PostgreSQL. Skipped without STRIPE_TEST_SECRET_KEY, and must then
 * be reported as skipped (docs/integrations.md).
 *
 * Stripe cannot reach a test machine, so the events are read from the events API and signed here
 * with a made-up `whsec_` secret by the SDK's own helper. The hosted page cannot be paid through
 * the API, so a payment is a PaymentIntent carrying the metadata our session would give it.
 */
const secretKey = liveStripeKey();
const live = secretKey ? describe : describe.skip;

live('Stripe live events through the webhook route', () => {
  const TIMEOUT_MS = 120_000;
  const WEBHOOK_SECRET = `whsec_${randomBytes(24).toString('hex')}`;
  const stripe = liveStripeClient(secretKey ?? 'sk_test_unused');
  const sessions: string[] = [];
  let app: INestApplication;
  let w: OnlineWorld;
  let configId: string;

  beforeAll(async () => {
    await assertTestAccount(stripe);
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
            (key) => createStripeGateway(key, { httpClient: liveHttpClient() }),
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
        JSON.stringify({ secretKey, webhookSigningSecret: WEBHOOK_SECRET }),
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
  }, TIMEOUT_MS);

  afterAll(async () => {
    for (const id of sessions) await stripe.checkout.sessions.expire(id).catch(() => undefined);
    if (configId) {
      await w.prisma.paymentProviderConfig.update({
        where: { id: configId },
        data: { enabled: false, encryptedCredentials: null },
      });
    }
    await w?.cleanup();
    await app?.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
    delete process.env.COMMUNICATION_CREDENTIALS_KEY;
  });

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
  type Attempt = Awaited<ReturnType<typeof attemptOf>>;
  const orderStatus = async (id: string) =>
    (await w.prisma.order.findUniqueOrThrow({ where: { id } })).status;
  const casesOf = (subjectId: string) =>
    w.prisma.paymentReconciliationCase.count({ where: { subjectId } });

  async function checkedOut() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    expect(attempt.providerSessionRef).toMatch(/^cs_test_/);
    sessions.push(attempt.providerSessionRef!);
    return { orderId, attempt };
  }

  const pay = (a: Attempt) =>
    stripe.paymentIntents.create({
      amount: Number(a.amountMinor),
      currency: a.currency.toLowerCase(),
      payment_method: 'pm_card_visa',
      allowed_payment_method_types: ['card'],
      confirm: true,
      metadata: {
        attempt_id: a.id,
        payment_id: a.paymentId,
        order_id: a.orderId,
        market_id: a.marketId,
      },
    });

  /** The real event of one object, once Stripe has published it. */
  const eventOf = (type: Stripe.Event.Type, objectId: string) =>
    eventually(async () => {
      const page = await stripe.events.list({ type, limit: 100 });
      return page.data.find((e) => (e.data.object as { id?: string }).id === objectId);
    });

  function deliver(event: Stripe.Event, secret = WEBHOOK_SECRET) {
    const raw = JSON.stringify(event, null, 2);
    return w
      .http()
      .post(`/api/v1/payments/webhooks/stripe/${configId}`)
      .set('content-type', 'application/json; charset=utf-8')
      .set('stripe-signature', Stripe.webhooks.generateTestHeaderString({ payload: raw, secret }))
      .send(raw);
  }

  const rowOf = (event: Stripe.Event) =>
    w.prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: {
        providerConfigId_providerEventId: {
          providerConfigId: configId,
          providerEventId: event.id,
        },
      },
    });

  /** Delivered, then consumed the way the worker consumes it. */
  async function process_(event: Stripe.Event) {
    await deliver(event).expect(200);
    const row = await rowOf(event);
    const message = await w.prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: 'payment.webhook_received', aggregateId: row.id },
    });
    const job: IntegrationEventJob = {
      messageId: message.id,
      eventType: message.eventType,
      aggregateType: message.aggregateType,
      aggregateId: message.aggregateId,
      aggregateVersion: null,
      occurredAt: message.createdAt.toISOString(),
      payload: message.payload as Record<string, unknown>,
      headers: {},
    };
    const registry = new EventHandlerRegistry();
    new WebhookApplyHandler(registry, app.get(WebhookApplyService)).onModuleInit();
    await dispatchIntegrationEvent(job, registry, new ProcessedMessages(w.prisma));
    return rowOf(event);
  }

  it(
    'a real capture places the order once; a repeat and a decline change nothing',
    async () => {
      const { orderId, attempt } = await checkedOut();
      const intent = await pay(attempt);
      const succeeded = await eventOf('payment_intent.succeeded', intent.id);
      expect(succeeded.livemode).toBe(false);

      await deliver(succeeded, `whsec_${'0'.repeat(32)}`).expect(400);
      expect(await process_(succeeded)).toMatchObject({
        status: 'PROCESSED',
        outcomeCode: 'APPLIED',
        relatedAttemptId: attempt.id,
      });
      expect(await orderStatus(orderId)).toBe('PLACED');
      await deliver(succeeded).expect(200);
      expect(
        await w.prisma.paymentWebhookEvent.count({ where: { providerEventId: succeeded.id } }),
      ).toBe(1);
      expect(
        await w.prisma.paymentTransition.count({
          where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
        }),
      ).toBe(1);
      // The stored projection holds no client secret or card detail of the real object.
      const stored = JSON.stringify((await rowOf(succeeded)).payload);
      expect(stored).not.toContain('_secret_');
      expect(stored).not.toContain('payment_method');
      expect(await casesOf(attempt.id)).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    'a real expired session ends the attempt',
    async () => {
      const { orderId, attempt } = await checkedOut();
      await stripe.checkout.sessions.expire(attempt.providerSessionRef!);
      const expired = await eventOf('checkout.session.expired', attempt.providerSessionRef!);
      expect(await process_(expired)).toMatchObject({ outcomeCode: 'APPLIED' });
      expect((await attemptOf(orderId)).status).toBe('EXPIRED');
      expect(await casesOf(attempt.id)).toBe(0);
    },
    TIMEOUT_MS,
  );

  it(
    'a late real capture is refunded through Stripe; refund events arrive in any order',
    async () => {
      const { orderId, attempt } = await checkedOut();
      const deadlines = app.get(PaymentDeadlineService);
      await w.ageWindow(orderId, 3600);
      await deadlines.runDeadline(orderId);
      await deadlines.runDeadline(orderId);
      expect(await orderStatus(orderId)).toBe('CANCELLED');

      const intent = await pay(attempt);
      const succeeded = await eventOf('payment_intent.succeeded', intent.id);
      expect(await process_(succeeded)).toMatchObject({ outcomeCode: 'UNAPPLIED' });
      expect(await orderStatus(orderId)).toBe('CANCELLED');

      const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId } });
      expect(refund.amountMinor).toBe(attempt.amountMinor);
      await app.get(RefundExecutionService).execute(refund.id);
      const sent = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(sent).toMatchObject({ status: 'SUCCEEDED' });
      const real = await stripe.refunds.retrieve(sent.providerRefundRef!);
      expect(real).toMatchObject({ status: 'succeeded', amount: Number(attempt.amountMinor) });

      // `updated` first, then `created`: the settled refund is not moved back, and no case opens.
      for (const type of ['refund.updated', 'refund.created'] as const) {
        const event = await eventOf(type, sent.providerRefundRef!);
        expect(await process_(event)).toMatchObject({
          status: 'PROCESSED',
          relatedRefundId: refund.id,
        });
      }
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'SUCCEEDED',
      );
      expect(await casesOf(refund.id)).toBe(0);
    },
    TIMEOUT_MS,
  );
});
