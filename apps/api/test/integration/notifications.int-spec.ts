import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import type { INestApplication } from '@nestjs/common';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-NOTIFY-001 against the real API and PostgreSQL: the worker records in-app notifications from
 * real outbox rows exactly once, each application of an account sees only its own, and only the
 * read time of a notification can ever change.
 */
describe('Notifications (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let registry: EventHandlerRegistry;
  let processed: ProcessedMessages;
  let recorder: NotificationRecorder;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;

  /** The newest outbox row of an event, as the worker would receive it. */
  async function outboxJob(aggregateId: string, eventType: string): Promise<IntegrationEventJob> {
    const row = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId, eventType },
      orderBy: { createdAt: 'desc' },
    });
    return {
      messageId: row.id,
      eventType: row.eventType,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      aggregateVersion: row.aggregateVersion?.toString() ?? null,
      payload: row.payload as Record<string, unknown>,
      headers: {},
      occurredAt: row.createdAt.toISOString(),
    };
  }

  const list = (auth: Auth, query = '') =>
    world.http().get(`/api/v1/me/notifications${query}`).set(auth);

  /** Rows written straight to the table, for the reading side (one second apart, oldest first). */
  async function seed(userId: string, app: 'CUSTOMER_APP' | 'COURIER_APP', count: number) {
    const base = Date.now() - 60_000;
    const ids: string[] = [];
    for (let i = 0; i < count; i++) {
      const row = await prisma.notification.create({
        data: {
          userId,
          app,
          type: 'ORDER_ACCEPTED',
          data: { orderId: `seed-${i}` },
          sourceMessageId: crypto.randomUUID(),
          createdAt: new Date(base + i * 1000),
        },
      });
      ids.push(row.id);
    }
    return ids;
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    registry = new EventHandlerRegistry();
    processed = new ProcessedMessages(prisma);
    recorder = new NotificationRecorder(
      registry,
      new OrderParties(prisma),
      new OutboxWriter(),
      new TicketParties(prisma),
      new MerchantQueries(prisma),
    );
    recorder.onModuleInit();
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  describe('recording from outbox events', () => {
    it('an accepted order notifies its customer once, even when the event is redelivered', async () => {
      const { shop, productId } = await orders.pricedShop(ops);
      const placed = await orders.placeOrder(shop, productId);
      await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
      const job = await outboxJob(placed.orderId, 'order.accepted');

      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(1);
      // Redelivery: the processed_messages marker skips it.
      expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(0);
      // Even a second run outside the marker writes no second row (unique source key).
      const again = await prisma.$transaction((tx) => recorder.record(job, tx));
      expect(again).toEqual([]);

      const res = await list(placed.customer.auth).expect(200);
      expect(res.body.data.unreadCount).toBe(1);
      expect(res.body.data.items).toEqual([
        {
          id: expect.any(String),
          type: 'ORDER_ACCEPTED',
          data: { orderId: placed.orderId, orderNumber: placed.orderNumber },
          createdAt: expect.any(String),
          readAt: null,
        },
      ]);
      // The record announces itself for realtime (and, later, push), in the same transaction.
      const created = await prisma.outboxMessage.findMany({
        where: { eventType: 'notification.created', aggregateId: res.body.data.items[0].id },
      });
      expect(created).toHaveLength(1);
      expect(created[0]?.payload).toEqual({
        notificationId: res.body.data.items[0].id,
        userId: placed.customer.userId,
        app: 'CUSTOMER_APP',
        type: 'ORDER_ACCEPTED',
      });
      // The merchant is told on the live board, not here.
      const ownerList = await list(shop.owner).expect(200);
      expect(ownerList.body.data.items).toEqual([]);
    });

    it('tells an applicant each courier decision in the customer app, never the reason', async () => {
      const geo = await world.geography(ops);
      const apply = () =>
        world.customer().then(async (applicant) => {
          await world
            .http()
            .post('/api/v1/me/courier-application')
            .set(applicant.auth)
            .send({ cityId: geo.cityId, vehicleType: 'MOTORCYCLE' })
            .expect(201);
          return applicant;
        });
      const decide = async (userId: string, decision: string) => {
        await world
          .http()
          .post(`/api/v1/admin/couriers/${userId}/${decision}`)
          .set(ops)
          .send({ reason: 'internal staff note' })
          .expect(200);
        const job = await outboxJob(userId, 'courier.decided');
        expect(job.payload).toEqual({ courierId: userId, decision });
        expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(1);
        expect(await dispatchIntegrationEvent(job, registry, processed)).toBe(0);
      };
      const types = async (auth: Auth) =>
        ((await list(auth).expect(200)).body.data.items as { type: string; data: object }[]).map(
          (n) => [n.type, n.data],
        );

      const approved = await apply();
      for (const decision of ['approve', 'suspend', 'reinstate']) {
        await decide(approved.userId, decision);
      }
      // The newest first.
      expect(await types(approved.auth)).toEqual([
        ['COURIER_REINSTATED', {}],
        ['COURIER_SUSPENDED', {}],
        ['COURIER_APPLICATION_APPROVED', {}],
      ]);
      const rejected = await apply();
      await decide(rejected.userId, 'reject');
      expect(await types(rejected.auth)).toEqual([['COURIER_APPLICATION_REJECTED', {}]]);
      expect(JSON.stringify((await list(rejected.auth)).body)).not.toContain('internal staff');
    });

    it("a rejection carries its reason; the customer's own cancellation notifies nobody", async () => {
      const { shop, productId } = await orders.pricedShop(ops);
      const rejected = await orders.placeOrder(shop, productId);
      await orders
        .merchant(shop.owner, rejected.orderId, 'reject', { reasonCode: 'OUT_OF_STOCK' })
        .expect(200);
      await dispatchIntegrationEvent(
        await outboxJob(rejected.orderId, 'order.rejected'),
        registry,
        processed,
      );
      const res = await list(rejected.customer.auth).expect(200);
      expect(
        res.body.data.items.map((n: { type: string; data: object }) => [n.type, n.data]),
      ).toEqual([
        [
          'ORDER_REJECTED',
          {
            orderId: rejected.orderId,
            orderNumber: rejected.orderNumber,
            reasonCode: 'OUT_OF_STOCK',
          },
        ],
      ]);

      const cancelled = await orders.placeOrder(shop, productId);
      await world
        .http()
        .post(`/api/v1/orders/${cancelled.orderId}/cancel`)
        .set(cancelled.customer.auth)
        .set('Idempotency-Key', orders.key())
        .send({})
        .expect(200);
      expect(
        await dispatchIntegrationEvent(
          await outboxJob(cancelled.orderId, 'order.cancelled'),
          registry,
          processed,
        ),
      ).toBe(1);
      const none = await list(cancelled.customer.auth).expect(200);
      expect(none.body.data.items).toEqual([]);
    });
  });

  describe('reading', () => {
    it("each app of one account sees only its own; another account's notification is 404", async () => {
      const geo = await world.geography(ops);
      const courier = await world.courier(ops, geo.cityId);
      const asCustomer = await world
        .http()
        .post('/api/v1/auth/login')
        .send({ identifier: courier.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
        .expect(200);
      const customerAuth = {
        Authorization: `Bearer ${asCustomer.body.data.accessToken as string}`,
      };
      const [customerOnly] = await seed(courier.userId, 'CUSTOMER_APP', 1);
      const [courierOnly] = await seed(courier.userId, 'COURIER_APP', 1);

      const inCustomerApp = await list(customerAuth).expect(200);
      expect(inCustomerApp.body.data.items.map((n: { id: string }) => n.id)).toEqual([
        customerOnly,
      ]);
      const inCourierApp = await list(courier.auth).expect(200);
      expect(inCourierApp.body.data.items.map((n: { id: string }) => n.id)).toEqual([courierOnly]);

      // Across apps of the same account, and across accounts: not found, and nothing changes.
      const other = await world.customer();
      for (const [auth, id] of [
        [customerAuth, courierOnly],
        [courier.auth, customerOnly],
        [other.auth, customerOnly],
      ] as const) {
        const res = await world
          .http()
          .post(`/api/v1/me/notifications/${id}/read`)
          .set(auth)
          .expect(404);
        expect(res.body.error.code).toBe('NOTIFICATION_NOT_FOUND');
      }
      await world.http().post('/api/v1/me/notifications/read-all').set(other.auth).expect(200);
      const untouched = await prisma.notification.findMany({
        where: { id: { in: [customerOnly!, courierOnly!] } },
      });
      expect(untouched.every((n) => n.readAt === null)).toBe(true);
    });

    it('pages newest first without gaps or repeats; a foreign cursor is refused', async () => {
      const c = await world.customer();
      const ids = await seed(c.userId, 'CUSTOMER_APP', 5);
      const newestFirst = ids.slice().reverse();

      const seen: string[] = [];
      let cursor: string | null = null;
      let pages = 0;
      do {
        const query: string = `?limit=2${cursor ? `&before=${cursor}` : ''}`;
        const res = await list(c.auth, query).expect(200);
        seen.push(...res.body.data.items.map((n: { id: string }) => n.id));
        cursor = res.body.data.nextCursor;
        pages += 1;
      } while (cursor);
      expect(seen).toEqual(newestFirst);
      expect(pages).toBe(3);

      const stranger = await world.customer();
      const refused = await list(stranger.auth, `?before=${ids[0]}`).expect(400);
      expect(refused.body.error.code).toBe('INVALID_CURSOR');
      await list(c.auth, '?limit=51').expect(400);
    });

    it('read once keeps the first time; read-all clears the unread count', async () => {
      const c = await world.customer();
      const [first] = await seed(c.userId, 'CUSTOMER_APP', 3);
      const path = `/api/v1/me/notifications/${first}/read`;

      const once = await world.http().post(path).set(c.auth).expect(200);
      expect(once.body.data.readAt).not.toBeNull();
      const twice = await world.http().post(path).set(c.auth).expect(200);
      expect(twice.body.data.readAt).toBe(once.body.data.readAt);

      const count = () =>
        world.http().get('/api/v1/me/notifications/unread-count').set(c.auth).expect(200);
      expect((await count()).body.data.count).toBe(2);
      const all = await world.http().post('/api/v1/me/notifications/read-all').set(c.auth);
      expect(all.status).toBe(200);
      expect(all.body.data.updated).toBe(2);
      expect((await count()).body.data.count).toBe(0);
    });
  });

  it('the database allows only marking read, once (tests run as the runtime role)', async () => {
    const c = await world.customer();
    const [id] = await seed(c.userId, 'CUSTOMER_APP', 1);
    await expect(
      prisma.notification.update({ where: { id: id! }, data: { type: 'ORDER_DELIVERED' } }),
    ).rejects.toThrow(/only be marked read/);
    await expect(
      prisma.notification.update({ where: { id: id! }, data: { data: { orderId: 'other' } } }),
    ).rejects.toThrow(/only be marked read/);
    await prisma.notification.update({ where: { id: id! }, data: { readAt: new Date() } });
    await expect(
      prisma.notification.update({ where: { id: id! }, data: { readAt: new Date() } }),
    ).rejects.toThrow(/only be marked read/);
    await expect(
      prisma.notification.create({
        data: {
          userId: c.userId,
          app: 'CUSTOMER_APP',
          type: 'bad type',
          sourceMessageId: crypto.randomUUID(),
        },
      }),
    ).rejects.toThrow(/notifications_type_check/);
  });
});
