import type { INestApplication } from '@nestjs/common';
import { Test } from '@nestjs/testing';
import { randomBytes, randomUUID } from 'node:crypto';
import Stripe from 'stripe';
import { PinoLogger } from 'nestjs-pino';
import { CaptureFeeFollowUpService } from '../../src/modules/payments/application/capture-fee-followup.service.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { WebhookInboxService } from '../../src/modules/payments/application/webhook-inbox.service.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import { AppModule } from '../../src/app.module.js';
import { keyRing } from '../../src/common/security/key-rings.js';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { APP_ENV } from '../../src/config/config.module.js';
import { type AppEnv, parseEnv } from '../../src/config/env.js';
import { PAYMENT_PROVIDER } from '../../src/modules/payments/application/payment-provider.token.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { WebhookApplyService } from '../../src/modules/payments/application/webhook-apply.service.js';
import { RegistryStripeCredentials } from '../../src/modules/payments/infrastructure/stripe/stripe-credentials.db.js';
import { StripeGatewayStub } from '../../src/modules/payments/infrastructure/stripe/stripe-gateway.stub.js';
import { StripePaymentAdapter } from '../../src/modules/payments/infrastructure/stripe/stripe-payment.adapter.js';
import { WebhookAdaptersBootstrap } from '../../src/modules/payments/infrastructure/webhook-adapters.bootstrap.js';
import { WebhookVerifierRegistry } from '../../src/modules/payments/application/webhook-verifier.registry.js';
import { WebhookApplyHandler } from '../../src/modules/payments/infrastructure/webhook-apply.handler.js';
import { PaymentDeadlineService } from '../../src/modules/payments/payments.public.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { WorkerModule } from '../../src/worker.module.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-PAYMENT-007: Stripe's signed events through the real HTTP endpoint (raw body), the S3 inbox
 * and the outbox consumer path (plus the worker's dependency graph), against real PostgreSQL. Stripe itself is the
 * deterministic gateway stub and the signatures come from the SDK's test helper: no network, no key.
 */
/** The key of this run, as the key ring the server builds from it. */
const testRing = () => ({
  purpose: 'communication-credentials' as const,
  current: process.env.COMMUNICATION_CREDENTIALS_KEY!,
  previous: [],
});

describe('Stripe webhooks (real API, inbox and consumer path; no Stripe calls)', () => {
  const SECRET = 'whsec_integration_secret_value';
  const stub = new StripeGatewayStub();
  let app: INestApplication;
  // Closed only after the suite: closing it earlier takes shared connections from the API app.
  let worker: { close(): Promise<void> } | undefined;
  let w: OnlineWorld;
  let configId: string;

  const stripeProvider = {
    inject: [PrismaService, APP_ENV],
    factory: (prisma: PrismaService, env: AppEnv) =>
      new StripePaymentAdapter(
        new RegistryStripeCredentials(prisma, keyRing(env, 'communication-credentials'), {
          warn: () => undefined,
        }),
        () => stub,
        { nodeEnv: env.NODE_ENV, productionEnabled: false },
      ),
  };

  beforeAll(async () => {
    stub.idSuffix = `_${randomUUID().slice(0, 8)}`;
    process.env.PAYMENT_PROVIDER = 'stripe';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    process.env.COMMUNICATION_CREDENTIALS_KEY = randomBytes(32).toString('base64');
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(PAYMENT_PROVIDER)
      .useFactory(stripeProvider)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    // YER is not a verified Stripe currency (ADR-0036 §12), so this market settles in USD.
    w = await onlineWorld(app, { currency: 'USD' });
    await w.enableOnline({ route: false });
    const data = {
      enabled: true,
      encryptedCredentials: encryptSecret(
        testRing(),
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
    await worker?.close();
    await app.close();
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
  const eventRow = (providerEventId: string) =>
    w.prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: {
        providerConfigId_providerEventId: { providerConfigId: configId, providerEventId },
      },
    });

  function event(type: string, object: object, over: object = {}) {
    const id = `evt_${randomUUID()}`;
    const raw = JSON.stringify(
      {
        id,
        object: 'event',
        type,
        livemode: false,
        created: Math.floor(Date.now() / 1000),
        data: { object },
        ...over,
      },
      // Stripe pretty-prints: the signature must be checked over these exact bytes.
      null,
      2,
    );
    return { id, raw };
  }

  const metadata = (a: Attempt) => ({
    attempt_id: a.id,
    payment_id: a.paymentId,
    order_id: a.orderId,
    market_id: a.marketId,
  });
  const sessionObject = (a: Attempt, paymentIntent: string) => ({
    id: a.providerSessionRef,
    object: 'checkout.session',
    payment_intent: paymentIntent,
    payment_status: 'paid',
    amount_total: Number(a.amountMinor),
    currency: a.currency.toLowerCase(),
    metadata: metadata(a),
    customer_details: { name: 'Ali Hassan', email: 'ali@example.com' },
  });

  function post(
    raw: string,
    options: { secret?: string; timestamp?: number; signature?: string | null } = {},
  ) {
    const request = w
      .http()
      .post(`/api/v1/payments/webhooks/stripe/${configId}`)
      .set('content-type', 'application/json; charset=utf-8');
    if (options.signature !== null) {
      request.set(
        'stripe-signature',
        options.signature ??
          Stripe.webhooks.generateTestHeaderString({
            payload: raw,
            secret: options.secret ?? SECRET,
            ...(options.timestamp ? { timestamp: options.timestamp } : {}),
          }),
      );
    }
    return request.send(raw);
  }

  /** The outbox message, consumed the way the worker consumes it; the second delivery is a no-op. */
  async function work(providerEventId: string) {
    const row = await eventRow(providerEventId);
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
    const processed = new ProcessedMessages(w.prisma);
    expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(1);
    expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(0);
    return eventRow(providerEventId);
  }

  async function checkedOut() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    expect(attempt.providerSessionRef).toMatch(/^cs_test_/);
    return { orderId, attempt };
  }

  it('registers the Stripe adapter in the worker graph, so stored events are not ignored there', async () => {
    const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] })
      .overrideProvider(PAYMENT_PROVIDER)
      .useFactory(stripeProvider)
      .compile();
    // What Nest does when the worker starts (the whole worker is not started: it would consume).
    worker = moduleRef;
    moduleRef.get(WebhookAdaptersBootstrap, { strict: false }).onModuleInit();
    expect(moduleRef.get(WebhookVerifierRegistry, { strict: false }).get('stripe')).toBeDefined();
  }, 60_000);

  it('refuses a bad signature, a stale one, live mode and a foreign account; stores nothing', async () => {
    const { attempt } = await checkedOut();
    const { raw } = event('checkout.session.completed', sessionObject(attempt, 'pi_refused'));
    const before = await w.prisma.paymentWebhookEvent.count();
    const stale = Math.floor(Date.now() / 1000) - 3600;
    expect((await post(raw, { signature: null })).status).toBe(400);
    expect((await post(raw, { secret: 'whsec_other' })).status).toBe(400);
    expect((await post(raw, { timestamp: stale })).status).toBe(400);
    const signature = Stripe.webhooks.generateTestHeaderString({ payload: raw, secret: SECRET });
    expect((await post(raw.replace('pi_refused', 'pi_changed'), { signature })).status).toBe(400);
    const live = event('checkout.session.completed', sessionObject(attempt, 'pi_live'), {
      livemode: true,
    });
    expect((await post(live.raw)).status).toBe(400);

    const credentials = (extra: object) =>
      w.prisma.paymentProviderConfig.update({
        where: { id: configId },
        data: {
          encryptedCredentials: encryptSecret(
            testRing(),
            JSON.stringify({
              secretKey: 'sk_test_integration_key_value',
              webhookSigningSecret: SECRET,
              ...extra,
            }),
          ),
        },
      });
    await credentials({ expectedAccountRef: 'acct_ours' });
    const foreign = event('checkout.session.completed', sessionObject(attempt, 'pi_foreign'), {
      account: 'acct_theirs',
    });
    expect((await post(foreign.raw)).status).toBe(400);
    await credentials({});
    expect(await w.prisma.paymentWebhookEvent.count()).toBe(before);
  });

  it('stores one sanitised row per event id and places the order once across both capture events', async () => {
    const { orderId, attempt } = await checkedOut();
    const paymentIntent = stub.pay(attempt.providerSessionRef!);

    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(completed.raw).expect(200);
    await post(completed.raw).expect(200);
    expect(
      await w.prisma.paymentWebhookEvent.count({ where: { providerEventId: completed.id } }),
    ).toBe(1);
    const stored = JSON.stringify((await eventRow(completed.id)).payload);
    expect(stored).not.toContain('Ali');
    expect(stored).not.toContain('example.com');

    expect(await work(completed.id)).toMatchObject({
      status: 'PROCESSED',
      outcomeCode: 'APPLIED',
      relatedAttemptId: attempt.id,
    });
    expect(await orderStatus(orderId)).toBe('PLACED');

    const succeeded = event('payment_intent.succeeded', {
      id: paymentIntent,
      status: 'succeeded',
      amount_received: Number(attempt.amountMinor),
      currency: attempt.currency.toLowerCase(),
      metadata: metadata(attempt),
    });
    await post(succeeded.raw).expect(200);
    expect(await work(succeeded.id)).toMatchObject({
      status: 'PROCESSED',
      outcomeCode: 'DUPLICATE',
    });
    expect(
      await w.prisma.paymentTransition.count({
        where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
      }),
    ).toBe(1);
    expect(
      await w.prisma.paymentReconciliationCase.count({ where: { subjectId: attempt.id } }),
    ).toBe(0);
  });

  it('a signed capture for another amount is UNAPPLIED with a case; the order is not placed', async () => {
    const { orderId, attempt } = await checkedOut();
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    const completed = event('checkout.session.completed', {
      ...sessionObject(attempt, paymentIntent),
      amount_total: Number(attempt.amountMinor) + 100,
    });
    await post(completed.raw).expect(200);
    expect(await work(completed.id)).toMatchObject({
      status: 'PROCESSED',
      outcomeCode: 'UNAPPLIED',
    });
    expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');
    expect(
      await w.prisma.paymentReconciliationCase.count({
        where: { subjectId: attempt.id, kind: 'AMOUNT_MISMATCH' },
      }),
    ).toBe(1);
  });

  it('PaymentIntent succeeded before the session completed: one capture, no case', async () => {
    const { orderId, attempt } = await checkedOut();
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    const succeeded = event('payment_intent.succeeded', {
      id: paymentIntent,
      status: 'succeeded',
      amount_received: Number(attempt.amountMinor),
      currency: attempt.currency.toLowerCase(),
      metadata: metadata(attempt),
    });
    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(succeeded.raw).expect(200);
    await post(completed.raw).expect(200);
    expect(await work(succeeded.id)).toMatchObject({ outcomeCode: 'APPLIED' });
    expect(await work(completed.id)).toMatchObject({ outcomeCode: 'DUPLICATE' });
    expect(await orderStatus(orderId)).toBe('PLACED');
    expect(
      await w.prisma.paymentTransition.count({
        where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
      }),
    ).toBe(1);
    expect(
      await w.prisma.paymentReconciliationCase.count({ where: { subjectId: attempt.id } }),
    ).toBe(0);
  });

  it('session expired, then the PaymentIntent canceled: no case, nothing changes', async () => {
    const { orderId, attempt } = await checkedOut();
    const expired = event('checkout.session.expired', {
      id: attempt.providerSessionRef,
      metadata: metadata(attempt),
    });
    await post(expired.raw).expect(200);
    expect(await work(expired.id)).toMatchObject({ outcomeCode: 'APPLIED' });
    expect((await attemptOf(orderId)).status).toBe('EXPIRED');
    const canceled = event('payment_intent.canceled', {
      id: 'pi_canceled_after_expiry',
      status: 'canceled',
      cancellation_reason: 'automatic',
      metadata: metadata(attempt),
    });
    await post(canceled.raw).expect(200);
    expect(await work(canceled.id)).toMatchObject({ status: 'IGNORED' });
    expect((await attemptOf(orderId)).status).toBe('EXPIRED');
    expect(
      await w.prisma.paymentReconciliationCase.count({ where: { subjectId: attempt.id } }),
    ).toBe(0);
  });

  it('a PRODUCTION Stripe config refuses even a signed live event in a production deployment', async () => {
    const config = await w.prisma.paymentProviderConfig.create({
      data: {
        providerKey: 'stripe',
        mode: 'PRODUCTION',
        enabled: false,
        encryptedCredentials: encryptSecret(
          testRing(),
          JSON.stringify({
            secretKey: 'sk_test_integration_key_value',
            webhookSigningSecret: SECRET,
          }),
        ),
      },
    });
    try {
      const env = { ...app.get<AppEnv>(APP_ENV), NODE_ENV: 'production' } as AppEnv;
      const logger = {
        setContext: () => undefined,
        warn: () => undefined,
      } as unknown as PinoLogger;
      const inbox = new WebhookInboxService(
        w.prisma,
        app.get(WebhookVerifierRegistry),
        app.get(PolicyResolver),
        app.get(OutboxWriter),
        logger,
        env,
      );
      const live = event('checkout.session.completed', { id: 'cs_live_1' }, { livemode: true });
      await expect(
        inbox.receive({
          providerKey: 'stripe',
          configId: config.id,
          rawBody: Buffer.from(live.raw),
          signatureOf: () =>
            Stripe.webhooks.generateTestHeaderString({ payload: live.raw, secret: SECRET }),
        }),
      ).rejects.toMatchObject({ status: 400 });
      expect(
        await w.prisma.paymentWebhookEvent.count({ where: { providerConfigId: config.id } }),
      ).toBe(0);
    } finally {
      await w.prisma.paymentProviderConfig.delete({ where: { id: config.id } });
    }
  });

  it('acknowledges an unknown type and a decline, and changes nothing', async () => {
    const { orderId, attempt } = await checkedOut();
    const unknown = event('customer.created', { id: 'cus_1', email: 'ali@example.com' });
    const declined = event('payment_intent.payment_failed', {
      id: 'pi_declined',
      status: 'requires_payment_method',
      currency: 'usd',
      metadata: metadata(attempt),
    });
    for (const e of [unknown, declined]) {
      await post(e.raw).expect(200);
      expect(await work(e.id)).toMatchObject({ status: 'IGNORED' });
    }
    expect((await attemptOf(orderId)).status).toBe('REQUIRES_ACTION');
    expect(await orderStatus(orderId)).toBe('AWAITING_PAYMENT');
  });

  it('a late capture on a cancelled order is UNAPPLIED and refunded; refund.updated is applied', async () => {
    const { orderId, attempt } = await checkedOut();
    const deadlines = app.get(PaymentDeadlineService);
    await w.ageWindow(orderId, 905);
    expect(await deadlines.runDeadline(orderId)).toBe('EXPIRE_REQUESTED');
    await w.ageWindow(orderId, 3600);
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    expect(await deadlines.runDeadline(orderId)).toBe('CANCELLED');
    expect(await orderStatus(orderId)).toBe('CANCELLED');

    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(completed.raw).expect(200);
    expect(await work(completed.id)).toMatchObject({
      status: 'PROCESSED',
      outcomeCode: 'UNAPPLIED',
    });
    expect(await orderStatus(orderId)).toBe('CANCELLED');
    const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId } });
    expect(refund.amountMinor).toBe(attempt.amountMinor);

    stub.refundStatusOnCreate = 'pending';
    await app.get(RefundExecutionService).execute(refund.id);
    const sent = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
    expect(sent.status).toBe('PROCESSING');

    const updated = event('refund.updated', {
      id: sent.providerRefundRef,
      object: 'refund',
      status: 'succeeded',
      amount: Number(sent.amountMinor),
      currency: sent.currency.toLowerCase(),
      payment_intent: paymentIntent,
      metadata: { ...metadata(attempt), refund_id: sent.id },
    });
    await post(updated.raw).expect(200);
    expect(await work(updated.id)).toMatchObject({
      status: 'PROCESSED',
      relatedRefundId: refund.id,
    });
    expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
      'SUCCEEDED',
    );
    // Stripe later reports the settled refund as failed: money moved, a person decides (D-030).
    const failed = event('refund.failed', {
      id: sent.providerRefundRef,
      object: 'refund',
      status: 'failed',
      failure_reason: 'unknown',
      amount: Number(sent.amountMinor),
      currency: sent.currency.toLowerCase(),
      payment_intent: paymentIntent,
      metadata: { ...metadata(attempt), refund_id: sent.id },
    });
    await post(failed.raw).expect(200);
    expect(await work(failed.id)).toMatchObject({ status: 'PROCESSED' });
    expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
      'SUCCEEDED',
    );
    expect(
      await w.prisma.paymentReconciliationCase.count({
        where: { kind: 'REFUND_FAILED_AFTER_SUCCESS', subjectId: refund.id },
      }),
    ).toBe(1);
    // A settled refund never reopens the order.
    expect(await orderStatus(orderId)).toBe('CANCELLED');
  });

  // ── the processing fee (docs/payment-lifecycle.md §4.7) ────────────────────

  /** The attempt's postings, by kind: `side code amount`. */
  async function lines(attemptId: string): Promise<Record<string, string[]>> {
    const rows = await w.prisma.ledgerTransaction.findMany({
      where: { sourceId: attemptId },
      include: { entries: { include: { account: true } } },
    });
    return Object.fromEntries(
      rows.map((t) => [
        t.kind,
        t.entries.map((e) => `${e.direction} ${e.account.code} ${e.amountMinor}`).sort(),
      ]),
    );
  }
  const onePostingOfEach = (a: Attempt, fee: number) => ({
    'online.captured': [
      `CREDIT customer_prepayments ${a.amountMinor}`,
      `DEBIT payment_provider_clearing ${a.amountMinor}`,
    ],
    'online.provider_fee': [
      `CREDIT payment_provider_clearing ${fee}`,
      `DEBIT expense_processing_fees ${fee}`,
    ],
  });

  it('a signed capture carries no fee: the follow-up read books it once', async () => {
    const { attempt } = await checkedOut();
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(completed.raw).expect(200);
    expect(await work(completed.id)).toMatchObject({ outcomeCode: 'APPLIED' });
    expect(Object.keys(await lines(attempt.id))).toEqual(['online.captured']);

    // Stripe books the balance transaction after the event.
    stub.bookFee(paymentIntent, 59);
    expect(await app.get(CaptureFeeFollowUpService).run(attempt.id)).toBe(true);
    expect(await lines(attempt.id)).toEqual(onePostingOfEach(attempt, 59));

    const succeeded = event('payment_intent.succeeded', {
      id: paymentIntent,
      status: 'succeeded',
      amount_received: Number(attempt.amountMinor),
      currency: attempt.currency.toLowerCase(),
      metadata: metadata(attempt),
    });
    await post(succeeded.raw).expect(200);
    expect(await work(succeeded.id)).toMatchObject({ outcomeCode: 'DUPLICATE' });
    expect(await lines(attempt.id)).toEqual(onePostingOfEach(attempt, 59));
    expect(
      await w.prisma.paymentReconciliationCase.count({ where: { subjectId: attempt.id } }),
    ).toBe(0);
  });

  it('a status read with the fee before the signed event: still one P2', async () => {
    const { attempt } = await checkedOut();
    stub.feeAmount = 61;
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    stub.feeAmount = 0;
    await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');
    expect(await lines(attempt.id)).toEqual(onePostingOfEach(attempt, 61));
    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(completed.raw).expect(200);
    expect(await work(completed.id)).toMatchObject({ outcomeCode: 'DUPLICATE' });
    expect(await lines(attempt.id)).toEqual(onePostingOfEach(attempt, 61));
    expect(await app.get(CaptureFeeFollowUpService).run(attempt.id)).toBe(false);
  });

  it('a Stripe fee settled in another currency is a case, never a posting', async () => {
    const { attempt } = await checkedOut();
    const paymentIntent = stub.pay(attempt.providerSessionRef!);
    const completed = event('checkout.session.completed', sessionObject(attempt, paymentIntent));
    await post(completed.raw).expect(200);
    await work(completed.id);
    stub.bookFee(paymentIntent, 55, 'eur');
    expect(await app.get(CaptureFeeFollowUpService).run(attempt.id)).toBe(true);
    expect(Object.keys(await lines(attempt.id))).toEqual(['online.captured']);
    expect((await attemptOf(attempt.orderId)).feeMinor).toBeNull();
    expect(
      await w.prisma.paymentReconciliationCase.count({
        where: { subjectId: attempt.id, kind: 'FEE_CURRENCY_MISMATCH' },
      }),
    ).toBe(1);
  });
});
