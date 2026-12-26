import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PinoLogger } from 'nestjs-pino';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { DeviceTokenRevoker } from '../../src/modules/notifications/application/device-token-revoker.js';
import {
  PushDelivery,
  PushRetryError,
} from '../../src/modules/notifications/application/push-delivery.js';
import { PushProvider } from '../../src/modules/notifications/application/push-provider.js';
import { TemplateResolver } from '../../src/modules/notifications/application/template-resolver.js';
import {
  FAKE_TOKEN,
  FakePushProvider,
} from '../../src/modules/notifications/infrastructure/fake-push.provider.js';
import { FcmPushProvider } from '../../src/modules/notifications/infrastructure/fcm-push.provider.js';
import type { PushMessage } from '../../src/modules/notifications/domain/push.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-NOTIFY-003 against the real API and PostgreSQL: device-token registration, ending a session
 * revokes its tokens, and the push delivery job (with a deterministic fake provider) records
 * every outcome, revokes dead tokens, retries transient errors and never touches an order.
 */
describe('Push notifications (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let templates: TemplateResolver;
  const logger = { setContext: () => undefined, warn: () => undefined } as unknown as PinoLogger;

  const tok = (prefix = 'fcm-') => `${prefix}${randomUUID().replaceAll('-', '')}`;
  const http = () => world.http();
  const register = (auth: Auth, token: string, extra: object = {}) =>
    http()
      .post('/api/v1/me/device-tokens')
      .set(auth)
      .set('Idempotency-Key', randomUUID())
      .send({ token, platform: 'ANDROID', locale: 'en', ...extra });

  const deliveryOf = (provider: PushProvider) =>
    new PushDelivery(prisma, provider, templates, logger, new OrderParties(prisma));

  /** A notification row for a user, as the recorder writes it. */
  const notify = (
    userId: string,
    type = 'ORDER_ACCEPTED',
    data: object = { orderId: randomUUID() },
  ) =>
    prisma.notification.create({
      data: { userId, app: 'CUSTOMER_APP', type, data, sourceMessageId: randomUUID() },
    });

  const tokenRow = (token: string) => prisma.deviceToken.findUniqueOrThrow({ where: { token } });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await app.get(RedisService).ping();
    templates = app.get(TemplateResolver);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('device tokens API', () => {
    it('registers, never returns the token, and the same token again is idempotent', async () => {
      const me = await world.customer();
      const token = tok();
      const first = await register(me.auth, token).expect(200);
      expect(first.body.data).toMatchObject({
        app: 'CUSTOMER_APP',
        platform: 'ANDROID',
        locale: 'en',
        tokenHint: `…${token.slice(-6)}`,
      });
      expect(JSON.stringify(first.body)).not.toContain(token);

      const again = await register(me.auth, token, { platform: 'IOS', locale: 'ar' }).expect(200);
      expect(again.body.data.id).toBe(first.body.data.id);
      expect(again.body.data).toMatchObject({ platform: 'IOS', locale: 'ar' });
      expect(await prisma.deviceToken.count({ where: { token } })).toBe(1);

      const list = await http().get('/api/v1/me/device-tokens').set(me.auth).expect(200);
      expect(list.body.data.items).toHaveLength(1);
      expect(JSON.stringify(list.body)).not.toContain(token);
    });

    it('validates the body', async () => {
      const me = await world.customer();
      await register(me.auth, 'short').expect(400);
      await register(me.auth, tok(), { platform: 'WINDOWS' }).expect(400);
      await register(me.auth, tok(), { unknown: 1 }).expect(400);
      await register(me.auth, 'has spaces in it and is long enough').expect(400);
    });

    it('refreshes the token of a device, keeping its id', async () => {
      const me = await world.customer();
      const old = tok();
      const registered = await register(me.auth, old).expect(200);
      const id = registered.body.data.id as string;
      const fresh = tok();
      const res = await http()
        .put(`/api/v1/me/device-tokens/${id}`)
        .set(me.auth)
        .set('Idempotency-Key', randomUUID())
        .send({ token: fresh })
        .expect(200);
      expect(res.body.data.id).toBe(id);
      expect((await prisma.deviceToken.findUniqueOrThrow({ where: { id } })).token).toBe(fresh);
      expect(await prisma.deviceToken.count({ where: { token: old } })).toBe(0);
    });

    it('revokes a token; revoking again is a no-op; a revoked token can be registered again', async () => {
      const me = await world.customer();
      const token = tok();
      const id = (await register(me.auth, token).expect(200)).body.data.id as string;
      const del = () =>
        http()
          .delete(`/api/v1/me/device-tokens/${id}`)
          .set(me.auth)
          .set('Idempotency-Key', randomUUID());
      await del().expect(200);
      const first = await tokenRow(token);
      expect(first).toMatchObject({ revokedReason: 'USER_REVOKED' });
      await del().expect(200);
      expect((await tokenRow(token)).revokedAt).toEqual(first.revokedAt);
      const list = await http().get('/api/v1/me/device-tokens').set(me.auth).expect(200);
      expect(list.body.data.items).toEqual([]);

      await register(me.auth, token).expect(200);
      expect((await tokenRow(token)).revokedAt).toBeNull();
    });

    it('another account cannot see, refresh or revoke a device (404); registering its token moves it', async () => {
      const alice = await world.customer();
      const bob = await world.customer();
      const token = tok();
      const id = (await register(alice.auth, token).expect(200)).body.data.id as string;

      await http()
        .put(`/api/v1/me/device-tokens/${id}`)
        .set(bob.auth)
        .set('Idempotency-Key', randomUUID())
        .send({ token: tok() })
        .expect(404);
      await http()
        .delete(`/api/v1/me/device-tokens/${id}`)
        .set(bob.auth)
        .set('Idempotency-Key', randomUUID())
        .expect(404);
      expect(
        (await http().get('/api/v1/me/device-tokens').set(bob.auth).expect(200)).body.data.items,
      ).toEqual([]);
      expect((await tokenRow(token)).revokedAt).toBeNull();

      // The phone changed hands: Bob signed in on it and registered the same token.
      await register(bob.auth, token).expect(200);
      expect((await tokenRow(token)).userId).toBe(bob.userId);
      expect(
        (await http().get('/api/v1/me/device-tokens').set(alice.auth).expect(200)).body.data.items,
      ).toEqual([]);
    });

    it('requires a session', async () => {
      await http()
        .post('/api/v1/me/device-tokens')
        .send({ token: tok(), platform: 'IOS' })
        .expect(401);
      await http().get('/api/v1/me/device-tokens').expect(401);
    });
  });

  describe('sign-out revokes tokens', () => {
    it('logout revokes the tokens of that session only, once the worker handles the event', async () => {
      const me = await world.customer();
      const sessionA = me.auth;
      const second = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: me.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
        .expect(200);
      const sessionB = { Authorization: `Bearer ${second.body.data.accessToken as string}` };

      const tokenA = tok();
      const tokenB = tok();
      await register(sessionA, tokenA).expect(200);
      await register(sessionB, tokenB).expect(200);

      await http().post('/api/v1/auth/logout').set(sessionA).expect(200);

      const registry = new EventHandlerRegistry();
      new DeviceTokenRevoker(registry).onModuleInit();
      const event = await prisma.outboxMessage.findFirstOrThrow({
        where: { eventType: 'identity.sessions_revoked', aggregateId: me.userId },
        orderBy: { createdAt: 'desc' },
      });
      const job = {
        messageId: event.id,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        aggregateVersion: null,
        payload: event.payload as Record<string, unknown>,
        headers: {},
        occurredAt: event.createdAt.toISOString(),
      };
      const processed = new ProcessedMessages(prisma);
      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(1);
      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(0);

      expect(await tokenRow(tokenA)).toMatchObject({ revokedReason: 'SESSION_ENDED' });
      expect((await tokenRow(tokenB)).revokedAt).toBeNull();
    });
  });

  describe('delivery job', () => {
    it('sends to every active device with localized text and no personal data in the payload', async () => {
      const me = await world.customer();
      const en = tok();
      const ar = tok();
      await register(me.auth, en, { locale: 'en' }).expect(200);
      await register(me.auth, ar, { locale: 'ar' }).expect(200);
      const orderId = randomUUID();
      const n = await notify(me.userId, 'ORDER_ACCEPTED', { orderId, reasonCode: 'X' });
      const fake = new FakePushProvider();

      const result = await deliveryOf(fake).deliver(n.id);
      expect(result).toMatchObject({ sent: 2, failed: 0 });
      const byToken = new Map(fake.sent.map((m) => [m.token, m] as const));
      expect(byToken.get(en)?.title).toBe('Your order was accepted');
      expect(byToken.get(ar)?.title).toBe('تم قبول طلبك');
      for (const m of fake.sent) {
        expect(m.data).toEqual({ notificationId: n.id, type: 'ORDER_ACCEPTED', orderId });
        // Nothing about the customer: no phone, name, address or amount reaches the lock screen.
        const wire = JSON.stringify(m).toLowerCase();
        for (const secret of [me.phone, 'customer', 'street', 'total']) {
          expect(wire).not.toContain(secret.toLowerCase());
        }
      }
      expect(
        await prisma.pushDelivery.count({ where: { notificationId: n.id, status: 'SENT' } }),
      ).toBe(2);

      // A redelivered job pushes nothing more.
      expect(await deliveryOf(fake).deliver(n.id)).toMatchObject({ sent: 0 });
      expect(fake.sent).toHaveLength(2);
    });

    it('uses a published PUSH template, and the built-in text again once it is archived', async () => {
      const me = await world.customer();
      await register(me.auth, tok(), { locale: 'en' }).expect(200);
      // Templates are never deleted: reuse the slot of an earlier run and add a version.
      const slot = { key: 'order.expired', channel: 'PUSH', locale: 'en', scope: 'GLOBAL' };
      const template =
        (await prisma.notificationTemplate.findFirst({ where: slot })) ??
        (await prisma.notificationTemplate.create({ data: slot }));
      const last = await prisma.notificationTemplateVersion.aggregate({
        where: { templateId: template.id },
        _max: { version: true },
      });
      const version = await prisma.notificationTemplateVersion.create({
        data: {
          templateId: template.id,
          version: (last._max.version ?? 0) + 1,
          status: 'PUBLISHED',
          publishedAt: new Date(),
          title: 'Too late',
          body: 'Order {{orderRef}} timed out.',
        },
      });
      try {
        const priced = await orders.pricedShop(ops);
        const { orderId, orderNumber } = await orders.placeOrder(priced.shop, priced.productId);
        const fake = new FakePushProvider();
        await deliveryOf(fake).deliver((await notify(me.userId, 'ORDER_EXPIRED', { orderId })).id);
        expect(fake.sent[0]).toMatchObject({
          title: 'Too late',
          body: `Order ${orderNumber} timed out.`,
        });
      } finally {
        await prisma.notificationTemplateVersion.update({
          where: { id: version.id },
          data: { status: 'ARCHIVED', archivedAt: new Date() },
        });
      }
      const after = new FakePushProvider();
      await deliveryOf(after).deliver((await notify(me.userId, 'ORDER_EXPIRED')).id);
      expect(after.sent[0]?.title).toBe('Your order expired');
    });

    it('revokes an unregistered token and keeps pushing to the others', async () => {
      const me = await world.customer();
      const dead = tok(FAKE_TOKEN.unregistered);
      const good = tok();
      await register(me.auth, dead).expect(200);
      await register(me.auth, good).expect(200);
      const n = await notify(me.userId);
      const fake = new FakePushProvider();

      expect(await deliveryOf(fake).deliver(n.id)).toMatchObject({ sent: 1, revoked: 1 });
      expect(await tokenRow(dead)).toMatchObject({ revokedReason: 'PROVIDER_INVALID' });
      expect((await tokenRow(good)).revokedAt).toBeNull();
      const row = await prisma.pushDelivery.findFirstOrThrow({
        where: { notificationId: n.id, deviceTokenId: (await tokenRow(dead)).id },
      });
      expect(row).toMatchObject({
        status: 'TOKEN_REVOKED',
        errorCode: 'registration-token-not-registered',
      });

      // Never pushed again to the revoked token.
      const next = await notify(me.userId);
      await deliveryOf(fake).deliver(next.id);
      expect(fake.attemptsFor(dead)).toBe(1);
    });

    it('retries a transient error, then succeeds without double-sending the other device', async () => {
      const me = await world.customer();
      const flaky = tok(FAKE_TOKEN.transient);
      const good = tok();
      await register(me.auth, flaky).expect(200);
      await register(me.auth, good).expect(200);
      const n = await notify(me.userId);
      const fake = new FakePushProvider();
      fake.succeedFromAttempt = 3;
      const delivery = deliveryOf(fake);

      await expect(delivery.deliver(n.id)).rejects.toBeInstanceOf(PushRetryError);
      expect(await prisma.pushDelivery.count({ where: { notificationId: n.id } })).toBe(1);
      await expect(delivery.deliver(n.id)).rejects.toBeInstanceOf(PushRetryError);
      expect(await delivery.deliver(n.id)).toMatchObject({ sent: 1 });
      expect(
        await prisma.pushDelivery.count({ where: { notificationId: n.id, status: 'SENT' } }),
      ).toBe(2);
      expect(fake.sent.filter((m) => m.token === good)).toHaveLength(1);
    });

    it('records FAILED when transient errors outlive every retry, and keeps the token', async () => {
      const me = await world.customer();
      const flaky = tok(FAKE_TOKEN.transient);
      await register(me.auth, flaky).expect(200);
      const n = await notify(me.userId);
      const fake = new FakePushProvider();

      expect(await deliveryOf(fake).deliver(n.id, true)).toMatchObject({ failed: 1 });
      expect(
        await prisma.pushDelivery.findFirstOrThrow({ where: { notificationId: n.id } }),
      ).toMatchObject({
        status: 'FAILED',
        errorCode: 'server-unavailable',
      });
      expect((await tokenRow(flaky)).revokedAt).toBeNull();
    });

    it('tries a refused message once: FAILED, no retry, and the token is kept', async () => {
      const me = await world.customer();
      const refused = tok(FAKE_TOKEN.rejected);
      await register(me.auth, refused).expect(200);
      const n = await notify(me.userId);
      const fake = new FakePushProvider();
      const delivery = deliveryOf(fake);

      // Not the last attempt: a transient answer would ask for a retry here.
      expect(await delivery.deliver(n.id)).toMatchObject({ failed: 1 });
      await delivery.deliver(n.id);
      expect(fake.attemptsFor(refused)).toBe(1);
      expect((await tokenRow(refused)).revokedAt).toBeNull();
    });

    it('records SKIPPED and sends nothing when push is not configured', async () => {
      const me = await world.customer();
      await register(me.auth, tok()).expect(200);
      const n = await notify(me.userId);
      const none = new FcmPushProvider(undefined);
      expect(none.isConfigured()).toBe(false);

      expect(await deliveryOf(none).deliver(n.id)).toMatchObject({ skipped: 1, sent: 0 });
      expect(
        await prisma.pushDelivery.findFirstOrThrow({ where: { notificationId: n.id } }),
      ).toMatchObject({
        status: 'SKIPPED',
        errorCode: 'NOT_CONFIGURED',
      });
    });

    it('a provider that throws is a retry, and never reaches the order flow', async () => {
      const { shop, productId } = await orders.pricedShop(ops);
      const placed = await orders.placeOrder(shop, productId);
      await register(placed.customer.auth, tok()).expect(200);
      const exploding: PushProvider = {
        isConfigured: () => true,
        send: (_m: PushMessage) => Promise.reject(new Error('FCM is down')),
      };

      // The order flow commits first; the push side fails afterwards, on its own.
      await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
      const n = await notify(placed.customer.userId, 'ORDER_ACCEPTED', { orderId: placed.orderId });
      await expect(deliveryOf(exploding).deliver(n.id)).rejects.toBeInstanceOf(PushRetryError);
      expect(await deliveryOf(exploding).deliver(n.id, true)).toMatchObject({ failed: 1 });

      const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
      expect(order.status).toBe('ACCEPTED');
    });
  });
});
