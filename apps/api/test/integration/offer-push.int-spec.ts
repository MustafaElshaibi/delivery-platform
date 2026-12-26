import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import type { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { CourierAssignmentQueries } from '../../src/modules/delivery/delivery.public.js';
import { OfferPushDelivery } from '../../src/modules/notifications/application/offer-push.js';
import { PushDelivery } from '../../src/modules/notifications/application/push-delivery.js';
import { PushProvider } from '../../src/modules/notifications/application/push-provider.js';
import { TemplateResolver } from '../../src/modules/notifications/application/template-resolver.js';
import type { PushMessage } from '../../src/modules/notifications/domain/push.js';
import {
  FAKE_TOKEN,
  FakePushProvider,
} from '../../src/modules/notifications/infrastructure/fake-push.provider.js';
import {
  PUSH_QUEUE,
  PushQueue,
} from '../../src/modules/notifications/infrastructure/push-queue.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { redisOptionsFromUrl } from '../../src/platform/redis/redis-options.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-MOBILE-013 (ADR-0051) against the real API, PostgreSQL and Redis: a new delivery offer
 * reaches the offered courier's devices through the outbox event and the BullMQ push queue, is
 * never sent once the offer closed, is not repeated by retries, and never touches dispatch.
 */
describe('Push for a new delivery offer (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let env: AppEnv;
  const logger = {
    setContext: () => undefined,
    warn: () => undefined,
  } as unknown as PinoLogger;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const tok = (prefix = 'fcm-') => `${prefix}${randomUUID().replaceAll('-', '')}`;

  const register = (auth: Auth, token: string, locale = 'en') =>
    world
      .http()
      .post('/api/v1/me/device-tokens')
      .set(auth)
      .set('Idempotency-Key', randomUUID())
      .send({ token, platform: 'ANDROID', locale })
      .expect(200);

  const offerPush = (provider: PushProvider) =>
    new OfferPushDelivery(prisma, provider, new CourierAssignmentQueries(prisma), logger);

  /** A shop of its own market, one online courier with devices, and the offer made to them. */
  async function offered(tokens: string[] = [tok()]) {
    const { shop, productId, geo } = await orders.pricedShop(ops);
    const courier = await world.courier(ops, geo.cityId, { online: true, location: near });
    for (const token of tokens) await register(courier.auth, token);
    const placed = await orders.placeOrder(shop, productId, { quantity: 1 });
    await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    expect(offer.courierId).toBe(courier.userId);
    const job = {
      offerId: offer.id,
      deliveryId: delivery.id,
      courierId: courier.userId,
      expiresAt: offer.expiresAt.toISOString(),
    };
    return { shop, geo, courier, tokens, offer, delivery, job, ...placed };
  }

  /** Runs one attempt and returns what the job would remember. */
  async function attempt(
    provider: PushProvider,
    job: Parameters<OfferPushDelivery['deliver']>[0],
    final = false,
  ) {
    let done = job.done ?? [];
    let error: unknown;
    const result = await offerPush(provider)
      .deliver(job, final, (ids) => {
        done = ids;
        return Promise.resolve();
      })
      .catch((e: unknown) => {
        error = e;
        return undefined;
      });
    return { result, error, job: { ...job, done } };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    env = app.get<AppEnv>(APP_ENV);
    const redis = app.get(RedisService);
    await redis.ping();
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('the delivery.offered event reaches only that courier’s devices, through the queue', async () => {
    const bystander = tok();
    const customerToken = tok();
    const provider = new FakePushProvider();

    const registry = new EventHandlerRegistry();
    const queue = new PushQueue(
      registry,
      new PushDelivery(
        prisma,
        provider,
        app.get(TemplateResolver),
        logger,
        new OrderParties(prisma),
      ),
      offerPush(provider),
      env,
      logger,
    );
    const cleaner = new Queue(PUSH_QUEUE, { connection: redisOptionsFromUrl(env.REDIS_URL) });
    await cleaner.obliterate({ force: true });
    queue.onModuleInit();
    queue.onApplicationBootstrap();
    try {
      const first = tok();
      const second = tok();
      const t = await offered([first, second]);
      const other = await world.courier(ops, t.geo.cityId, { online: true });
      await register(other.auth, bystander);
      const buyer = await world.customer();
      await register(buyer.auth, customerToken);

      const row = await prisma.outboxMessage.findFirstOrThrow({
        where: { eventType: 'delivery.offered', aggregateId: t.delivery.id },
      });
      const event: IntegrationEventJob = {
        messageId: row.id,
        eventType: row.eventType,
        aggregateType: row.aggregateType,
        aggregateId: row.aggregateId,
        aggregateVersion: null,
        payload: row.payload as Record<string, unknown>,
        headers: {},
        occurredAt: row.createdAt.toISOString(),
      };
      const processed = new ProcessedMessages(prisma);
      // Delivered twice by the outbox: still one job and one push per device.
      await dispatchIntegrationEvent(event, registry, processed);
      await dispatchIntegrationEvent(event, registry, processed);

      const mine = () => provider.sent.filter((m) => [first, second].includes(m.token));
      for (let i = 0; i < 100 && mine().length < 2; i += 1) {
        await new Promise((r) => setTimeout(r, 100));
      }
      await new Promise((r) => setTimeout(r, 500));
      await dispatchIntegrationEvent(event, registry, processed);
      await new Promise((r) => setTimeout(r, 500));

      expect(
        mine()
          .map((m) => m.token)
          .sort(),
      ).toEqual([first, second].sort());
      expect(provider.sent.map((m) => m.token)).not.toContain(bystander);
      expect(provider.sent.map((m) => m.token)).not.toContain(customerToken);
      const sent = mine()[0]!;
      expect(sent.data).toEqual({
        type: 'DELIVERY_OFFER',
        deliveryId: t.delivery.id,
        offerId: t.offer.id,
        expiresAt: t.offer.expiresAt.toISOString(),
      });
      expect(sent).toMatchObject({
        collapseKey: `offer-${t.offer.id}`,
        androidDataOnly: true,
        title: 'New delivery offer',
      });
      expect(sent.ttlSeconds).toBeGreaterThan(0);
      expect(sent.ttlSeconds).toBeLessThanOrEqual(
        Math.ceil((t.offer.expiresAt.getTime() - t.offer.createdAt.getTime()) / 1000),
      );
      // No in-app record stands behind an offer (ADR-0051).
      expect(
        await prisma.notification.count({
          where: { userId: t.courier.userId, app: 'COURIER_APP' },
        }),
      ).toBe(0);
    } finally {
      await queue.beforeApplicationShutdown();
      await cleaner.obliterate({ force: true });
      await cleaner.close();
      await queue.onApplicationShutdown();
    }
  });

  it('sends nothing after the offer was declined', async () => {
    const t = await offered();
    await world
      .http()
      .post(`/api/v1/courier/offers/${t.offer.id}/decline`)
      .set(t.courier.auth)
      .set('Idempotency-Key', randomUUID())
      .expect(200);
    const provider = new FakePushProvider();
    await attempt(provider, t.job);
    expect(provider.sent).toEqual([]);
  });

  it('sends nothing after the offer was accepted', async () => {
    const t = await offered();
    await world
      .http()
      .post(`/api/v1/courier/offers/${t.offer.id}/accept`)
      .set(t.courier.auth)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(200);
    const provider = new FakePushProvider();
    await attempt(provider, t.job);
    expect(provider.sent).toEqual([]);
  });

  it('sends nothing after expiry, even before the offer is marked expired', async () => {
    const t = await offered();
    await prisma.$executeRaw`
      UPDATE delivery_offers
         SET created_at = now() - interval '2 minutes', expires_at = now() - interval '1 second'
       WHERE id = ${t.offer.id}::uuid`;
    const provider = new FakePushProvider();
    await attempt(provider, t.job);
    expect(provider.sent).toEqual([]);
  });

  it('sends nothing for another courier’s offer', async () => {
    const t = await offered();
    const stranger = tok();
    const other = await world.courier(ops, t.geo.cityId);
    await register(other.auth, stranger);
    const provider = new FakePushProvider();
    await attempt(provider, { ...t.job, courierId: other.userId });
    expect(provider.sent).toEqual([]);
  });

  it('retries only the device that failed, and stops retrying once the offer closed', async () => {
    const good = tok();
    const flaky = tok(FAKE_TOKEN.transient);
    const t = await offered([good, flaky]);
    const provider = new FakePushProvider();

    const first = await attempt(provider, t.job);
    expect((first.error as Error).name).toBe('PushRetryError');
    const second = await attempt(provider, first.job);
    expect((second.error as Error).name).toBe('PushRetryError');
    expect(provider.attemptsFor(good)).toBe(1);
    expect(provider.attemptsFor(flaky)).toBe(2);

    await world
      .http()
      .post(`/api/v1/courier/offers/${t.offer.id}/decline`)
      .set(t.courier.auth)
      .set('Idempotency-Key', randomUUID())
      .expect(200);
    const third = await attempt(provider, second.job);
    expect(third.error).toBeUndefined();
    expect(provider.attemptsFor(flaky)).toBe(2);
  });

  it('revokes a token the provider does not know', async () => {
    const dead = tok(FAKE_TOKEN.unregistered);
    const t = await offered([dead]);
    const { result } = await attempt(new FakePushProvider(), t.job);
    expect(result).toMatchObject({ revoked: 1 });
    expect(await prisma.deviceToken.findUniqueOrThrow({ where: { token: dead } })).toMatchObject({
      revokedReason: 'PROVIDER_INVALID',
    });
  });

  it('a failing or unconfigured provider leaves the offer as it was', async () => {
    const t = await offered();
    class Broken extends PushProvider {
      isConfigured() {
        return true;
      }
      send(_message: PushMessage): Promise<never> {
        return Promise.reject(new Error('down'));
      }
    }
    const failed = await attempt(new Broken(), t.job, true);
    expect(failed.error).toBeUndefined();
    expect(failed.result).toMatchObject({ failed: 1 });

    const off = new FakePushProvider();
    off.configured = false;
    await attempt(off, t.job);
    expect(off.sent).toEqual([]);

    expect(
      await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: t.offer.id } }),
    ).toMatchObject({ status: 'PENDING', expiresAt: t.offer.expiresAt });
    await world
      .http()
      .post(`/api/v1/courier/offers/${t.offer.id}/accept`)
      .set(t.courier.auth)
      .set('Idempotency-Key', randomUUID())
      .send({})
      .expect(200);
  });
});
