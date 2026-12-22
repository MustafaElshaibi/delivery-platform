import type { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { withoutCountry } from '../helpers/country-less-market.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';
import { liveRoutes } from '../helpers/route-inventory.js';
import { PaymentDeadlineService } from '../../src/modules/payments/payments.public.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { RefundExecutionService } from '../../src/modules/payments/application/refund-execution.service.js';
import { WebhookApplyService } from '../../src/modules/payments/application/webhook-apply.service.js';
import { WebhookPayloadRetention } from '../../src/modules/payments/infrastructure/webhook-payload-retention.js';
import {
  type PlaceHold,
  RetentionHoldService,
} from '../../src/modules/retention/application/retention-hold.service.js';
import { RetentionService } from '../../src/modules/retention/application/retention.service.js';
import { WebhookApplyHandler } from '../../src/modules/payments/infrastructure/webhook-apply.handler.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { Test } from '@nestjs/testing';
import { WorkerModule } from '../../src/worker.module.js';
import { PaymentWebhookSweeper } from '../../src/modules/payments/infrastructure/payment-webhook-sweeper.js';
import { signWebhookPayload } from '../../src/modules/payments/infrastructure/webhook-signing.js';

/**
 * T-PAYMENT-003 (S3): the verified, durable webhook inbox against real PostgreSQL, with the fake
 * provider's signed events. Nothing here trusts a browser: money only moves through a signed event.
 */
/** The key of this run, as the key ring the server builds from it. */
const testRing = () => ({
  purpose: 'communication-credentials' as const,
  current: process.env.COMMUNICATION_CREDENTIALS_KEY!,
  previous: [],
});

describe('Payment webhook inbox (real API + PostgreSQL, fake sandbox provider)', () => {
  const SECRET = 'whsec_test_secret_value';
  const ACCOUNT = 'acct_test_1';
  let app: INestApplication;
  let w: OnlineWorld;
  let apply: WebhookApplyService;
  let online: OnlinePaymentsService;
  let deadlines: PaymentDeadlineService;
  let configId: string;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    process.env.COMMUNICATION_CREDENTIALS_KEY = randomBytes(32).toString('base64');
    app = await createTestApp();
    w = await onlineWorld(app);
    apply = app.get(WebhookApplyService);
    online = app.get(OnlinePaymentsService);
    deadlines = app.get(PaymentDeadlineService);
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
    configId = await setCredentials({ webhookSigningSecret: SECRET });
  });

  afterAll(async () => {
    await w.prisma.paymentProviderConfig.updateMany({ data: { encryptedCredentials: null } });
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
    delete process.env.COMMUNICATION_CREDENTIALS_KEY;
  });

  async function setCredentials(credentials: Record<string, string>, enabled = true) {
    const row = await w.prisma.paymentProviderConfig.update({
      where: { providerKey_mode: { providerKey: 'fake-sandbox', mode: 'SANDBOX' } },
      data: {
        enabled,
        encryptedCredentials: encryptSecret(testRing(), JSON.stringify(credentials)),
      },
    });
    return row.id;
  }

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
      orderBy: { sequence: 'desc' },
    });
  const orderRow = (orderId: string) =>
    w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
  const eventRow = (eventId: string) =>
    w.prisma.paymentWebhookEvent.findUniqueOrThrow({
      where: {
        providerConfigId_providerEventId: { providerConfigId: configId, providerEventId: eventId },
      },
    });
  const eventCount = (where: object = {}) => w.prisma.paymentWebhookEvent.count({ where });
  const ageReceived = (id: string) =>
    w.withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(
        "UPDATE payment_webhook_events SET received_at = now() - interval '400 days' WHERE id = $1",
        [id],
      );
      await db.query('COMMIT');
    });
  const process_ = (id: string) => w.prisma.$transaction((tx) => apply.process(tx, id));

  /** A fake-provider event for an attempt; PII fields are included on purpose. */
  function body(
    attempt: {
      id: string;
      paymentId: string;
      orderId: string;
      marketId: string;
      amountMinor: bigint;
      currency: string;
    },
    over: Record<string, unknown> = {},
    data: Record<string, unknown> = {},
  ) {
    return JSON.stringify({
      id: `evt_${randomUUID()}`,
      type: 'payment.captured',
      livemode: false,
      account: ACCOUNT,
      created: Math.floor(Date.now() / 1000),
      customer: { name: 'Ali Hassan', email: 'ali@example.com', phone: '+967700000000' },
      data: {
        attempt_id: attempt.id,
        payment_id: attempt.paymentId,
        order_id: attempt.orderId,
        market_id: attempt.marketId,
        payment_ref: `pi_${randomUUID()}`,
        amount_minor: attempt.amountMinor.toString(),
        currency: attempt.currency,
        billing_address: 'Street 1, Aden',
        card_fingerprint: 'fp_123',
        ...data,
      },
      ...over,
    });
  }
  const eventIdOf = (raw: string) => (JSON.parse(raw) as { id: string }).id;

  function post(
    raw: string,
    options: { secret?: string; t?: number; header?: string | null; id?: string } = {},
  ) {
    const t = options.t ?? Math.floor(Date.now() / 1000);
    const req = w
      .http()
      .post(`/api/v1/payments/webhooks/fake-sandbox/${options.id ?? configId}`)
      .set('content-type', 'application/json');
    if (options.header !== null) {
      req.set(
        'x-fake-signature',
        options.header ?? signWebhookPayload(options.secret ?? SECRET, t, raw),
      );
    }
    return req.send(raw);
  }

  async function paid() {
    const { orderId, customer } = await w.placeOnline();
    await w.checkout(customer, orderId).expect(200);
    const attempt = await attemptOf(orderId);
    return { orderId, attempt };
  }

  describe('refund events (S4)', () => {
    it('settles a refund from a signed event once, posts P5 once, and ignores a duplicate', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      await online.syncAttempt(attempt.id, 'SYSTEM');
      await w.prisma.$transaction((tx) =>
        app.get(OrderLifecycle).apply(tx, {
          orderId,
          to: 'REJECTED',
          actor: { type: 'MERCHANT', id: null },
          reasonCode: 'STORE_BUSY',
        }),
      );
      const refund = await w.prisma.refund.findFirstOrThrow({ where: { orderId } });
      w.fake.setRefundScenario(refund.id, 'pending');
      await app.get(RefundExecutionService).execute(refund.id);
      expect((await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } })).status).toBe(
        'PROCESSING',
      );
      const raw = JSON.stringify({
        id: `evt_${randomUUID()}`,
        type: 'refund.succeeded',
        livemode: false,
        account: ACCOUNT,
        created: Math.floor(Date.now() / 1000),
        data: {
          refund_id: refund.id,
          refund_ref: `fake-re:${refund.id}`,
          amount_minor: refund.amountMinor.toString(),
          currency: refund.currency,
        },
      });
      await post(raw).expect(200);
      await post(raw).expect(200); // duplicate delivery: stored once
      const row = await eventRow(eventIdOf(raw));
      expect(await eventCount({ providerEventId: eventIdOf(raw) })).toBe(1);
      expect(await process_(row.id)).toBe('PROCESSED');
      expect(await process_(row.id)).toBe('SKIPPED');
      const done = await w.prisma.refund.findUniqueOrThrow({ where: { id: refund.id } });
      expect(done.status).toBe('SUCCEEDED');
      expect((await eventRow(eventIdOf(raw))).relatedRefundId).toBe(refund.id);
      const kinds = (
        await w.prisma.ledgerTransaction.findMany({
          where: { sourceId: refund.id },
          select: { kind: true },
        })
      ).map((k) => k.kind);
      expect(kinds.sort()).toEqual(['refund.disbursed', 'refund.liability']);
    });
  });

  describe('refusal: nothing is stored', () => {
    it('bad or missing signature, stale timestamp, wrong environment, wrong account, bad config', async () => {
      const { attempt } = await paid();
      const before = [
        await eventCount(),
        await w.prisma.outboxMessage.count({ where: { eventType: 'payment.webhook_received' } }),
      ];
      const raw = body(attempt);
      const refused: [string, Promise<{ status: number }>][] = [
        ['wrong secret', post(raw, { secret: 'whsec_other' })],
        ['no signature', post(raw, { header: null })],
        ['garbage signature', post(raw, { header: 't=1,v1=zz' })],
        ['stale timestamp', post(raw, { t: Math.floor(Date.now() / 1000) - 3600 })],
        ['future timestamp', post(raw, { t: Math.floor(Date.now() / 1000) + 3600 })],
        ['live event on a sandbox config', post(body(attempt, { livemode: true }))],
        ['not an event', post('{"hello":1}')],
        [
          'body changed after signing',
          post(raw, {
            header: signWebhookPayload(SECRET, Math.floor(Date.now() / 1000), `${raw} `),
          }),
        ],
      ];
      for (const [name, req] of refused) expect([name, (await req).status]).toEqual([name, 400]);
      await setCredentials({ webhookSigningSecret: SECRET, expectedAccountRef: 'acct_other' });
      expect((await post(raw)).status).toBe(400); // account mismatch
      await setCredentials({ webhookSigningSecret: SECRET });
      expect((await post(raw, { id: randomUUID() })).status).toBe(404);
      expect((await post(raw, { id: 'not-a-uuid' })).status).toBe(400);
      const res = await w
        .http()
        .post(`/api/v1/payments/webhooks/stripe/${configId}`)
        .set('content-type', 'application/json')
        .send(raw);
      expect(res.status).toBe(404); // provider key does not match the config
      expect([
        await eventCount(),
        await w.prisma.outboxMessage.count({ where: { eventType: 'payment.webhook_received' } }),
      ]).toEqual(before);
    });

    it('a body over PAYMENT_WEBHOOK_MAX_BYTES is refused and not stored', async () => {
      const big = JSON.stringify({
        id: 'evt_big',
        type: 'x',
        livemode: false,
        pad: 'a'.repeat(300_000),
      });
      const before = await eventCount();
      expect((await post(big)).status).toBe(413);
      expect(await eventCount()).toBe(before);
    });
  });

  describe('the route is public but gated by the signature (authorization matrix)', () => {
    it('is @Public, answers an unsigned request with 400 (not 401), and is the only such payments route', async () => {
      const route = liveRoutes(app).find(
        (r) => r.route === 'POST /payments/webhooks/:providerKey/:configId',
      );
      expect(route).toMatchObject({ isPublic: true, permission: '-' });
      expect((await post('{}', { header: null })).status).toBe(400);
    });
  });

  describe('persist before 2xx', () => {
    it('stores a sanitized projection, the body hash and an outbox row; duplicates add nothing', async () => {
      const { orderId, attempt } = await paid();
      const raw = body(attempt);
      const id = eventIdOf(raw);
      const res = await post(raw);
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual({ received: true });
      const row = await eventRow(id);
      expect(row).toMatchObject({
        status: 'RECEIVED',
        eventType: 'payment.captured',
        livemode: false,
      });
      expect(row.payloadSha256).toBe(
        (await import('node:crypto')).createHash('sha256').update(raw).digest('hex'),
      );
      const stored = JSON.stringify(row.payload);
      for (const secret of [
        'Ali',
        'ali@example.com',
        '+967',
        'Street',
        'fp_123',
        'billing',
        'customer',
      ]) {
        expect(stored).not.toContain(secret);
      }
      expect(Object.keys(row.payload as object).sort()).toEqual(
        [
          'amountMinor',
          'attemptId',
          'currency',
          'marketId',
          'orderId',
          'paymentId',
          'paymentRef',
        ].sort(),
      );
      const outbox = () =>
        w.prisma.outboxMessage.count({
          where: { eventType: 'payment.webhook_received', aggregateId: row.id },
        });
      expect(await outbox()).toBe(1);

      // Redelivery (F4): 200 again, still one row, one outbox message.
      expect((await post(raw)).status).toBe(200);
      expect(await eventCount({ providerEventId: id })).toBe(1);
      expect(await outbox()).toBe(1);

      expect(await process_(row.id)).toBe('PROCESSED');
      expect(await eventRow(id)).toMatchObject({
        status: 'PROCESSED',
        outcomeCode: 'APPLIED',
        relatedAttemptId: attempt.id,
      });
      expect((await orderRow(orderId)).status).toBe('PLACED');
      // Processed again (outbox redelivery): a no-op.
      expect(await process_(row.id)).toBe('SKIPPED');
      expect(
        await w.prisma.paymentTransition.count({
          where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
        }),
      ).toBe(1);
    });

    it('50 concurrent identical deliveries give one row and one application', async () => {
      const { orderId, attempt } = await paid();
      const raw = body(attempt);
      const results = await Promise.all(Array.from({ length: 50 }, () => post(raw)));
      expect(results.every((r) => r.status === 200)).toBe(true);
      const row = await eventRow(eventIdOf(raw));
      expect(await eventCount({ providerEventId: row.providerEventId })).toBe(1);
      expect(await w.prisma.outboxMessage.count({ where: { aggregateId: row.id } })).toBe(1);
      await Promise.all([process_(row.id), process_(row.id), process_(row.id)]);
      expect((await eventRow(row.providerEventId)).status).toBe('PROCESSED');
      expect((await orderRow(orderId)).status).toBe('PLACED');
      expect(
        await w.prisma.paymentTransition.count({
          where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
        }),
      ).toBe(1);
    });

    it('the signature is checked over the exact bytes (escapes and spacing survive)', async () => {
      const { attempt } = await paid();
      const raw = body(attempt).replace('"type":', '"type" :  ').replace('Street', 'Stra\\u00dfe');
      expect((await post(raw)).status).toBe(200);
    });
  });

  describe('processing', () => {
    it('events out of order: a stale PENDING after the capture changes nothing; a failed event after capture neither', async () => {
      const { orderId, attempt } = await paid();
      const capture = body(attempt, {}, { payment_ref: 'pi_ooo' });
      await post(capture);
      await process_((await eventRow(eventIdOf(capture))).id);
      const processing = body(attempt, { type: 'payment.processing' }, { payment_ref: 'pi_ooo' });
      await post(processing);
      expect(await process_((await eventRow(eventIdOf(processing))).id)).toBe('PROCESSED');
      expect((await eventRow(eventIdOf(processing))).outcomeCode).toBe('STALE');
      expect((await attemptOf(orderId)).status).toBe('CAPTURED');
      expect((await orderRow(orderId)).status).toBe('PLACED');
    });

    it('a capture arriving before the checkout response is recorded still applies (CREATED → CAPTURED)', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      const raw = body(attempt, {}, { session_ref: 'cs_never_seen' });
      await post(raw);
      const id = (await eventRow(eventIdOf(raw))).id;
      expect(await process_(id)).toBe('PROCESSED');
      expect((await orderRow(orderId)).status).toBe('PLACED');
    });

    it('a late capture on a cancelled order is UNAPPLIED and the order is never reopened', async () => {
      const { orderId, customer } = await w.placeOnline();
      await w.checkout(customer, orderId).expect(200);
      const attempt = await attemptOf(orderId);
      await w.ageWindow(orderId, 905);
      expect(await deadlines.runDeadline(orderId)).toBe('EXPIRE_REQUESTED');
      await w.ageWindow(orderId, 3600);
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      expect(await deadlines.runDeadline(orderId)).toBe('CANCELLED');
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      expect(await process_(row.id)).toBe('PROCESSED');
      expect((await eventRow(eventIdOf(raw))).outcomeCode).toBe('UNAPPLIED');
      expect((await orderRow(orderId)).status).toBe('CANCELLED');
      const cases = await w.prisma.paymentReconciliationCase.findMany({
        where: { subjectId: attempt.id, kind: 'UNAPPLIED_CAPTURE' },
      });
      expect(cases).toHaveLength(1);
    });

    it('an event for an unknown attempt is DEFERRED with backoff, then DEAD with a WEBHOOK_UNMATCHED case', async () => {
      const ghost = {
        id: randomUUID(),
        paymentId: randomUUID(),
        orderId: randomUUID(),
        marketId: randomUUID(),
        amountMinor: 100n,
        currency: 'YER',
      };
      const raw = body(ghost);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      expect(await process_(row.id)).toBe('DEFERRED');
      const deferred = await eventRow(eventIdOf(raw));
      expect(deferred).toMatchObject({
        status: 'DEFERRED',
        attempts: 1,
        lastError: 'UNMATCHED_ATTEMPT',
      });
      expect(deferred.nextAttemptAt.getTime()).toBeGreaterThan(Date.now() + 10_000);
      expect(await process_(row.id)).toBe('SKIPPED'); // not due yet
      await w.withOwner((db) =>
        db.query(
          "UPDATE payment_webhook_events SET attempts = 9, next_attempt_at = now() - interval '1 second' WHERE id = $1",
          [row.id],
        ),
      );
      expect(await process_(row.id)).toBe('DEAD');
      expect((await eventRow(eventIdOf(raw))).status).toBe('DEAD');
      const cases = await w.prisma.paymentReconciliationCase.findMany({
        where: { subjectId: row.id },
      });
      expect(cases).toHaveLength(1);
      expect(cases[0]).toMatchObject({
        kind: 'WEBHOOK_UNMATCHED',
        subjectType: 'WEBHOOK_EVENT',
        status: 'ESCALATED',
        paymentId: null,
      });
    });

    it("another provider config's attempt is never matched", async () => {
      const { attempt } = await paid();
      const other = await w.prisma.paymentProviderConfig.upsert({
        where: { providerKey_mode: { providerKey: 'other-sandbox', mode: 'SANDBOX' } },
        update: {},
        create: { providerKey: 'other-sandbox', mode: 'SANDBOX', enabled: false },
      });
      const raw = body(attempt);
      const row = await w.prisma.paymentWebhookEvent.create({
        data: {
          providerConfigId: other.id,
          providerKey: 'fake-sandbox',
          providerEventId: eventIdOf(raw),
          eventType: 'payment.captured',
          livemode: false,
          payload: { attemptId: attempt.id, amountMinor: '1', currency: 'YER' },
          payloadSha256: 'a'.repeat(64),
        },
      });
      expect(await process_(row.id)).toBe('DEFERRED');
    });

    it('a transient error is FAILED with backoff, then succeeds on retry', async () => {
      const { orderId, attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      const original = online.applyProviderObservation;
      Object.assign(online, {
        applyProviderObservation: () => Promise.reject(new Error('boom')),
      });
      expect(await process_(row.id)).toBe('FAILED');
      Object.assign(online, { applyProviderObservation: original });
      const failed = await eventRow(eventIdOf(raw));
      expect(failed).toMatchObject({ status: 'FAILED', attempts: 1 });
      expect(failed.lastError).toBe('ERROR:Error');
      expect((await orderRow(orderId)).status).toBe('AWAITING_PAYMENT');
      await w.withOwner((db) =>
        db.query(
          "UPDATE payment_webhook_events SET next_attempt_at = now() - interval '1 second' WHERE id = $1",
          [row.id],
        ),
      );
      expect(await process_(row.id)).toBe('PROCESSED');
      expect((await orderRow(orderId)).status).toBe('PLACED');
    });

    it('unhandled event types are IGNORED (kept as evidence)', async () => {
      const { attempt } = await paid();
      const raw = body(attempt, { type: 'customer.created' });
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      expect(await process_(row.id)).toBe('IGNORED');
      expect(await eventRow(eventIdOf(raw))).toMatchObject({
        status: 'IGNORED',
        outcomeCode: 'UNHANDLED_TYPE',
      });
    });

    it('events for a disabled config are still received and processed (DC-004)', async () => {
      const { orderId, attempt } = await paid();
      await setCredentials({ webhookSigningSecret: SECRET }, false);
      try {
        const raw = body(attempt);
        expect((await post(raw)).status).toBe(200);
        expect(await process_((await eventRow(eventIdOf(raw))).id)).toBe('PROCESSED');
        expect((await orderRow(orderId)).status).toBe('PLACED');
      } finally {
        await setCredentials({ webhookSigningSecret: SECRET }, true);
      }
    });
  });

  describe('the worker process', () => {
    it('resolves the payments worker graph (handler, sweeper and their dependencies)', async () => {
      const moduleRef = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
      expect(moduleRef.get(WebhookApplyHandler, { strict: false })).toBeDefined();
      expect(moduleRef.get(PaymentWebhookSweeper, { strict: false })).toBeDefined();
      await moduleRef.close();
    }, 60_000);
  });

  describe('through the real outbox consumer path', () => {
    it('a redelivered payment.webhook_received message applies once (processed_messages marker)', async () => {
      const { orderId, attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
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
      new WebhookApplyHandler(registry, apply).onModuleInit();
      const processed = new ProcessedMessages(w.prisma);
      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(1);
      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(0); // marker: no-op
      expect((await orderRow(orderId)).status).toBe('PLACED');
      expect(await eventRow(eventIdOf(raw))).toMatchObject({
        status: 'PROCESSED',
        outcomeCode: 'APPLIED',
      });
      expect(
        await w.prisma.paymentTransition.count({
          where: { subjectId: attempt.id, toStatus: 'CAPTURED' },
        }),
      ).toBe(1);
    });
  });

  describe('sweep', () => {
    it('re-queues an event that was stored but never queued or processed, once, and it then applies', async () => {
      const { orderId, attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      const queued = () =>
        w.prisma.outboxMessage.count({
          where: { eventType: 'payment.webhook_received', aggregateId: row.id },
        });
      expect(await queued()).toBe(1);
      await apply.sweep();
      expect(await queued()).toBe(1); // too young: still within the unqueued window
      // The process died after the commit and the queued job was lost: age the row.
      await w.withOwner((db) =>
        db.query(
          "UPDATE payment_webhook_events SET updated_at = now() - interval '10 minutes' WHERE id = $1",
          [row.id],
        ),
      );
      await apply.sweep();
      expect(await queued()).toBe(2);
      await apply.sweep();
      expect(await queued()).toBe(2); // re-queued once, not every sweep
      expect(await process_(row.id)).toBe('PROCESSED');
      expect((await orderRow(orderId)).status).toBe('PLACED');
      await apply.sweep();
      expect(await queued()).toBe(2); // processed events are never re-queued
    });
  });

  describe('storage guarantees and retention', () => {
    it('evidence columns are immutable, rows are never deleted, the payload can only be erased', async () => {
      const { attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      await expect(
        w.prisma.paymentWebhookEvent.update({ where: { id: row.id }, data: { eventType: 'x' } }),
      ).rejects.toThrow(/immutable/);
      await expect(
        w.prisma.paymentWebhookEvent.update({
          where: { id: row.id },
          data: { payload: { attemptId: 'x' } },
        }),
      ).rejects.toThrow(/erased/);
      await expect(
        w.prisma.paymentWebhookEvent.delete({ where: { id: row.id } }),
      ).rejects.toThrow();
    });

    it('the payload of a finished event is nulled after the retention period; the row and its hash stay', async () => {
      const { attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      expect(await process_(row.id)).toBe('PROCESSED');
      await ageReceived(row.id);
      const target = app.get(WebhookPayloadRetention);
      const rules = [
        { marketId: null, countryCode: null, cutoff: new Date(Date.now() - 90 * 86_400_000) },
      ];
      const counted = await w.prisma.$transaction((tx) => target.count(rules, tx));
      expect(counted[0]!.eligible).toBeGreaterThanOrEqual(1);
      await w.prisma.$transaction((tx) => target.deleteBatch(rules, 1000, tx));
      const after = await eventRow(eventIdOf(raw));
      expect(after.payload).toBeNull();
      expect(after.payloadSha256).toBe(row.payloadSha256);
      expect(after.status).toBe('PROCESSED');
    });

    it('an unprocessed event is never erased; one found erased becomes DEAD with a case', async () => {
      const { attempt } = await paid();
      const raw = body(attempt);
      await post(raw);
      const row = await eventRow(eventIdOf(raw));
      await ageReceived(row.id);
      const target = app.get(WebhookPayloadRetention);
      const rules = [
        { marketId: null, countryCode: null, cutoff: new Date(Date.now() - 90 * 86_400_000) },
      ];
      await w.prisma.$transaction((tx) => target.deleteBatch(rules, 1000, tx));
      expect((await eventRow(eventIdOf(raw))).payload).not.toBeNull();
      await w.withOwner((db) =>
        db.query('UPDATE payment_webhook_events SET payload = NULL WHERE id = $1', [row.id]),
      );
      expect(await process_(row.id)).toBe('DEAD');
      const cases = await w.prisma.paymentReconciliationCase.findMany({
        where: { subjectId: row.id },
      });
      expect(cases.map((c) => [c.kind, c.status])).toEqual([['WEBHOOK_UNMATCHED', 'ESCALATED']]);
      expect((await eventRow(eventIdOf(raw))).lastError).toBe('PAYLOAD_ERASED');
    });

    describe('legal holds and open cases', () => {
      const holds = () => app.get(RetentionHoldService);
      const retention = () => app.get(RetentionService);
      const category = 'payment_webhook_payloads';
      let actor: { userId: string };
      const placed: string[] = [];

      beforeAll(async () => {
        const me = await w.http().get('/api/v1/me').set(w.superAdmin).expect(200);
        actor = { userId: me.body.data.id as string };
      });
      afterEach(async () => {
        for (const id of placed.splice(0)) await holds().release(actor, id, 'Test finished');
      });
      const hold = async (subject: Omit<PlaceHold, 'reason' | 'category'>) => {
        const row = await holds().place(actor, { category, reason: 'Webhook test', ...subject });
        placed.push(row.id);
      };
      const release = async () => {
        for (const id of placed.splice(0)) await holds().release(actor, id, 'Test finished');
      };

      /** An old, finished event matched to a payment of this suite's market. */
      const tied = async () => {
        const { attempt, orderId } = await paid();
        const raw = body(attempt);
        await post(raw);
        const row = await eventRow(eventIdOf(raw));
        expect(await process_(row.id)).toBe('PROCESSED');
        await ageReceived(row.id);
        const { customerId } = await orderRow(orderId);
        return { id: row.id, paymentId: attempt.paymentId, customerId };
      };
      /** An old, finished event matched to nothing. */
      const unmatched = async () => {
        const { attempt } = await paid();
        const raw = body(attempt, { type: 'customer.updated' });
        await post(raw);
        const row = await eventRow(eventIdOf(raw));
        expect(await process_(row.id)).toBe('IGNORED');
        await ageReceived(row.id);
        return row.id;
      };
      const erased = async (id: string) =>
        (await w.prisma.paymentWebhookEvent.findUniqueOrThrow({ where: { id } })).payload === null;
      /** A dry run and a purge of the same rows; they must agree. */
      const run = async () => {
        const dry = await retention().run({ category, mode: 'DRY_RUN', trigger: 'MANUAL' });
        const purge = await retention().run({ category, mode: 'PURGE', trigger: 'SCHEDULED' });
        expect(purge.status).toBe('COMPLETED');
        expect([purge.eligibleCount, purge.heldCount, purge.deletedCount]).toEqual([
          dry.eligibleCount,
          dry.heldCount,
          dry.eligibleCount,
        ]);
        return purge;
      };

      it('platform, country, market and account holds keep matched and unmatched events', async () => {
        await run(); // nothing older is left to confuse the counts
        const event = await tied();
        const other = await unmatched();
        const cases: [Omit<PlaceHold, 'reason' | 'category'>, boolean][] = [
          [{ scope: 'PLATFORM' }, true],
          [{ scope: 'COUNTRY', countryCode: 'YE' }, true],
          [{ scope: 'MARKET', marketId: w.geo.marketId }, true],
          [{ scope: 'USER', userId: event.customerId }, false],
        ];
        for (const [subject, keepsUnmatched] of cases) {
          const spare = keepsUnmatched ? other : await unmatched();
          await hold(subject);
          await run();
          expect([subject.scope, await erased(event.id)]).toEqual([subject.scope, false]);
          expect([subject.scope, await erased(spare)]).toEqual([subject.scope, !keepsUnmatched]);
          await release();
        }
        await run();
        expect([await erased(event.id), await erased(other)]).toEqual([true, true]);
      });

      it('a hold on another market keeps only the events that have no market', async () => {
        await run();
        const event = await tied();
        const other = await unmatched();
        const elsewhere = await w.world.geography(w.ops);
        await hold({ scope: 'MARKET', marketId: elsewhere.marketId });
        expect((await run()).heldCount).toBeGreaterThanOrEqual(1);
        expect([await erased(event.id), await erased(other)]).toEqual([true, false]);
        await release();
        await run();
        expect(await erased(other)).toBe(true);
      });

      it('a market without a country is kept by a country hold', async () => {
        await run();
        const event = await tied();
        await withoutCountry(w.geo.marketId, async () => {
          await hold({ scope: 'COUNTRY', countryCode: 'YE' });
          await run();
          expect(await erased(event.id)).toBe(false);
          await release();
          await run();
          expect(await erased(event.id)).toBe(true);
        });
      });

      it('the order function keeps an unknown order, and a known one only when held', async () => {
        const { orderId } = await paid();
        const kept = async (order: string) =>
          (
            await w.prisma.$queryRaw<{ kept: boolean }[]>`
              SELECT retention_hold_active_for_order(${category}, ${order}::uuid) AS kept`
          )[0]!.kept;
        expect(await kept(randomUUID())).toBe(true);
        expect(await kept(orderId)).toBe(false);
        await hold({ scope: 'MARKET', marketId: w.geo.marketId });
        expect(await kept(orderId)).toBe(true);
      });

      it('evidence of an unresolved reconciliation case stays until it is resolved', async () => {
        await run();
        const ofPayment = await tied();
        const ofEvent = await unmatched();
        const open = await Promise.all(
          [
            { kind: 'ATTEMPT_UNKNOWN', subjectType: 'ATTEMPT', subjectId: randomUUID() },
            { kind: 'WEBHOOK_UNMATCHED', subjectType: 'WEBHOOK_EVENT', subjectId: ofEvent },
          ].map((c, i) =>
            w.prisma.paymentReconciliationCase.create({
              data: { ...c, paymentId: i === 0 ? ofPayment.paymentId : null, status: 'ESCALATED' },
            }),
          ),
        );
        expect((await run()).heldCount).toBeGreaterThanOrEqual(2);
        expect([await erased(ofPayment.id), await erased(ofEvent)]).toEqual([false, false]);
        await w.withOwner(async (db) => {
          await db.query('BEGIN');
          await db.query("SET LOCAL session_replication_role = 'replica'");
          await db.query(
            "UPDATE payment_reconciliation_cases SET status = 'RESOLVED', resolution = 'INFORMATIONAL_CLOSED' WHERE id = ANY($1)",
            [open.map((c) => c.id)],
          );
          await db.query('COMMIT');
        });
        await run();
        expect([await erased(ofPayment.id), await erased(ofEvent)]).toEqual([true, true]);
      });
    });
  });
});
