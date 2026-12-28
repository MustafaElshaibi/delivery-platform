import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { RetentionService } from '../../src/modules/retention/application/retention.service.js';
import {
  RETENTION_SETTINGS,
  type RetentionSettings,
} from '../../src/modules/retention/application/retention.settings.js';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const NEAR_STORE = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

/**
 * T-DELIVERY-015 (D-172): the courier's first name, a call and messages, only between the
 * customer and the courier who holds the order now, against the real API and PostgreSQL.
 */
describe('Contact between customer and courier (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let env: AppEnv;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  type Courier = Awaited<ReturnType<ReturnType<typeof marketplace>['courier']>>;

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);
  const mine = (orderId: string) => `/api/v1/orders/${orderId}/messages`;
  const theirs = (deliveryId: string) => `/api/v1/courier/deliveries/${deliveryId}/messages`;
  const write = (auth: Auth, path: string, body: string, k = key()) =>
    http().post(path).set(auth).set('Idempotency-Key', k).send({ body });
  const read = async (auth: Auth, path: string) =>
    (await http().get(path).set(auth).expect(200)).body.data as {
      open: boolean;
      messages: { id: string; mine: boolean; body: string; seen: boolean }[];
    };
  const contact = async (auth: Auth, orderId: string) =>
    (await http().get(`/api/v1/orders/${orderId}/courier`).set(auth).expect(200)).body.data;

  async function assign(deliveryId: string, courier: Courier) {
    await dispatch.startDue(deliveryId);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId, courierId: courier.userId, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
  }

  /** An accepted order of a fresh market, held by a courier with a full name. */
  async function scene() {
    const shop = await orders.pricedShop(ops);
    const newCourier = () =>
      world.courier(ops, shop.geo.cityId, { online: true, location: NEAR_STORE });
    const courier = await newCourier();
    await prisma.user.update({
      where: { id: courier.userId },
      data: { displayName: 'Salem Ahmed Ali' },
    });
    const placed = await orders.placeOrder(shop.shop, shop.productId);
    await orders.merchant(shop.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    return { ...placed, shop, courier, newCourier, deliveryId: d.id };
  }
  async function held() {
    const t = await scene();
    await assign(t.deliveryId, t.courier);
    return t;
  }
  const events = (deliveryId: string) =>
    prisma.outboxMessage.findMany({
      where: { aggregateId: deliveryId, eventType: 'delivery.message_sent' },
      orderBy: { createdAt: 'asc' },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    env = app.get<AppEnv>(APP_ENV);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('shows who has the order from the assignment on: first name, vehicle and number', async () => {
    const t = await scene();
    expect(await contact(t.customer.auth, t.orderId)).toBeNull();
    expect(await read(t.customer.auth, mine(t.orderId))).toEqual({ open: false, messages: [] });

    await assign(t.deliveryId, t.courier);
    const { phone } = await prisma.user.findUniqueOrThrow({ where: { id: t.courier.userId } });
    expect(await contact(t.customer.auth, t.orderId)).toEqual({
      name: 'Salem',
      vehicleType: 'MOTORCYCLE',
      phone,
      chat: true,
      unread: 0,
    });
  });

  it('carries messages both ways, with unread counts, seen marks and one event for each', async () => {
    const t = await held();
    const sent = await write(t.customer.auth, mine(t.orderId), '  The red gate\r\nsecond floor ');
    expect(sent.status).toBe(201);
    expect(sent.body.data.messages).toEqual([
      {
        id: expect.any(String),
        mine: true,
        body: 'The red gate\nsecond floor',
        createdAt: expect.any(String),
        seen: false,
      },
    ]);
    await write(t.customer.auth, mine(t.orderId), 'Thank you').expect(201);

    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(current.body.data.messages).toEqual({ chat: true, unread: 2 });
    const inbox = await read(t.courier.auth, theirs(t.deliveryId));
    expect(inbox.messages.map((m) => [m.mine, m.body, m.seen])).toEqual([
      [false, 'The red gate\nsecond floor', false],
      [false, 'Thank you', false],
    ]);
    // Seen up to the message that was on the screen, not the one that came later.
    await http()
      .post(`${theirs(t.deliveryId)}/seen`)
      .set(t.courier.auth)
      .send({ lastMessageId: inbox.messages[0]!.id })
      .expect(200);
    expect((await read(t.customer.auth, mine(t.orderId))).messages.map((m) => m.seen)).toEqual([
      true,
      false,
    ]);

    await write(t.courier.auth, theirs(t.deliveryId), 'I am outside').expect(201);
    expect((await contact(t.customer.auth, t.orderId)).unread).toBe(1);

    const rows = await events(t.deliveryId);
    expect(rows.map((r) => (r.payload as { firstUnread: boolean }).firstUnread)).toEqual([
      true,
      false,
      true,
    ]);
    // Nothing written ever leaves through an event or a stored response.
    expect(JSON.stringify(rows.map((r) => r.payload))).not.toMatch(/red gate|outside|Thank/);
    const stored = await prisma.idempotencyRecord.findMany({
      where: { scope: { in: [`user:${t.customer.userId}`, `user:${t.courier.userId}`] } },
    });
    expect(stored.length).toBeGreaterThan(0);
    expect(JSON.stringify(stored)).not.toMatch(/red gate|outside|Thank/);
  });

  it('sends a repeated request once, and refuses an empty or too long text', async () => {
    const t = await held();
    const k = key();
    await write(t.customer.auth, mine(t.orderId), 'Hello', k).expect(201);
    const again = await write(t.customer.auth, mine(t.orderId), 'Hello', k).expect(201);
    expect(again.body.data.messages).toHaveLength(1);
    await write(t.customer.auth, mine(t.orderId), '   ').expect(400);
    await write(t.customer.auth, mine(t.orderId), 'a'.repeat(501)).expect(400);
    await write(t.customer.auth, mine(t.orderId), 'a'.repeat(500)).expect(201);
  });

  it('belongs to the two of them only', async () => {
    const t = await held();
    await write(t.customer.auth, mine(t.orderId), 'Private').expect(201);
    const other = await world.customer();
    const stranger = await t.newCourier();
    for (const path of [mine(t.orderId), `/api/v1/orders/${t.orderId}/courier`]) {
      await http().get(path).set(other.auth).expect(404);
      await http().get(path).set(t.courier.auth).expect(403);
      await http().get(path).set(t.shop.shop.owner).expect(403);
      await http().get(path).expect(401);
    }
    await write(other.auth, mine(t.orderId), 'Hi').expect(404);
    await http().get(theirs(t.deliveryId)).set(stranger.auth).expect(404);
    await write(stranger.auth, theirs(t.deliveryId), 'Hi').expect(404);
    await http().get(theirs(t.deliveryId)).set(t.customer.auth).expect(403);
  });

  it('starts empty for a new courier and closes for the one before', async () => {
    const t = await held();
    await write(t.customer.auth, mine(t.orderId), 'For Salem').expect(201);
    // Online already: the release offers the delivery to them at once.
    const second = await t.newCourier();
    await act(t.courier.auth, t.deliveryId, 'release', { reason: 'Vehicle problem' }).expect(200);
    expect(await contact(t.customer.auth, t.orderId)).toBeNull();
    const closed = await write(t.courier.auth, theirs(t.deliveryId), 'Sorry').expect(409);
    expect(closed.body.error.code).toBe('DELIVERY_CHAT_CLOSED');
    expect(await read(t.courier.auth, theirs(t.deliveryId))).toEqual({ open: false, messages: [] });

    await assign(t.deliveryId, second);
    expect(await read(second.auth, theirs(t.deliveryId))).toEqual({ open: true, messages: [] });
    expect((await read(t.customer.auth, mine(t.orderId))).messages).toEqual([]);
  });

  it('ends with the delivery: no name, number, text or new message', async () => {
    const t = await held();
    await write(t.courier.auth, theirs(t.deliveryId), 'On my way').expect(201);
    await orders.merchant(t.shop.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.shop.owner, t.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.deliveryId, step).expect(200);
    }
    expect((await contact(t.customer.auth, t.orderId)).name).toBe('Salem');
    const { expectedCashMinor } = await prisma.delivery.findUniqueOrThrow({
      where: { id: t.deliveryId },
    });
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: expectedCashMinor.toString(),
    }).expect(200);

    expect(await contact(t.customer.auth, t.orderId)).toBeNull();
    expect(await read(t.customer.auth, mine(t.orderId))).toEqual({ open: false, messages: [] });
    await write(t.customer.auth, mine(t.orderId), 'Thanks').expect(409);
    await write(t.courier.auth, theirs(t.deliveryId), 'Bye').expect(409);
  });

  it('never stores a message for a courier who released the order at the same moment', async () => {
    const t = await held();
    const results = await Promise.all([
      act(t.courier.auth, t.deliveryId, 'release', { reason: 'Vehicle problem' }),
      ...Array.from({ length: 6 }, (_, i) => write(t.customer.auth, mine(t.orderId), `m${i}`)),
    ]);
    expect(results[0]!.status).toBe(200);
    const sent = results.slice(1);
    expect(sent.every((r) => r.status === 201 || r.status === 409)).toBe(true);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    const rows = await prisma.deliveryMessage.findMany({ where: { deliveryId: t.deliveryId } });
    expect(rows).toHaveLength(sent.filter((r) => r.status === 201).length);
    expect(rows.every((m) => m.assignmentId === assignment.id)).toBe(true);
  });

  it('limits an account per hour, also for parallel requests', async () => {
    const t = await held();
    const before = env.ACCOUNT_DELIVERY_MESSAGES_PER_HOUR;
    Object.assign(env, { ACCOUNT_DELIVERY_MESSAGES_PER_HOUR: 3 });
    try {
      const sent = await Promise.all(
        Array.from({ length: 6 }, (_, i) => write(t.customer.auth, mine(t.orderId), `m${i}`)),
      );
      expect(sent.map((r) => r.status).sort()).toEqual([201, 201, 201, 429, 429, 429]);
      // The courier has a limit of their own.
      await write(t.courier.auth, theirs(t.deliveryId), 'Hello').expect(201);
    } finally {
      Object.assign(env, { ACCOUNT_DELIVERY_MESSAGES_PER_HOUR: before });
    }
  });

  it('follows the market: name, call and messages can each be switched off', async () => {
    const t = await held();
    await write(t.courier.auth, theirs(t.deliveryId), 'Hello').expect(201);
    await orders.setPolicy(ops, 'delivery.contact', 'MARKET', t.shop.geo.marketId, {
      showName: false,
      call: false,
      chat: false,
    });
    expect(await contact(t.customer.auth, t.orderId)).toEqual({
      name: null,
      vehicleType: 'MOTORCYCLE',
      phone: null,
      chat: false,
      unread: 0,
    });
    expect(await read(t.customer.auth, mine(t.orderId))).toEqual({ open: false, messages: [] });
    await write(t.customer.auth, mine(t.orderId), 'Hello').expect(409);
  });

  it('lets staff read a conversation for a complaint, and records that they did', async () => {
    const t = await held();
    await write(t.customer.auth, mine(t.orderId), 'Where are you?').expect(201);
    const path = `/api/v1/admin/deliveries/${t.deliveryId}/messages`;
    const res = await http().get(path).set(ops).expect(200);
    expect(res.body.data).toEqual([
      {
        id: expect.any(String),
        author: 'CUSTOMER',
        courierId: t.courier.userId,
        body: 'Where are you?',
        createdAt: expect.any(String),
      },
    ]);
    const log = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'delivery.messages_viewed', resourceId: t.deliveryId },
    });
    expect(log.metadata).toEqual({ messages: 1 });
    await http().get(path).set(t.customer.auth).expect(403);
    await http().get(`/api/v1/admin/deliveries/${randomUUID()}/messages`).set(ops).expect(404);
  });

  it('keeps what was said: the database refuses changes and deletion', async () => {
    const t = await held();
    await write(t.customer.auth, mine(t.orderId), 'Original').expect(201);
    const { id } = await prisma.deliveryMessage.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    const update = (data: object) => prisma.deliveryMessage.update({ where: { id }, data });
    await expect(update({ body: 'Changed' })).rejects.toThrow();
    await expect(update({ body: null })).rejects.toThrow();
    await expect(update({ author: 'COURIER' })).rejects.toThrow();
    await expect(prisma.deliveryMessage.delete({ where: { id } })).rejects.toThrow();
    await update({ seenAt: new Date() });
    await expect(update({ seenAt: null })).rejects.toThrow();
  });

  it('erases the text after its period, unless the order or the courier is on hold', async () => {
    const retention = app.get(RetentionService);
    const settings = app.get<RetentionSettings>(RETENTION_SETTINGS);
    const admin = await world.staff('SUPER_ADMIN');
    const purge = () =>
      retention.run({ category: 'delivery_messages', mode: 'PURGE', trigger: 'SCHEDULED' });
    const t = await held();
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    const written = (daysAgo: number) =>
      prisma.deliveryMessage.create({
        data: {
          deliveryId: t.deliveryId,
          assignmentId: assignment.id,
          author: 'CUSTOMER',
          authorId: t.customer.userId,
          body: 'Old words',
          createdAt: new Date(Date.now() - daysAgo * 86_400_000),
        },
      });
    const old = await written(91);
    const young = await written(89);
    const body = async (id: string) =>
      (await prisma.deliveryMessage.findUniqueOrThrow({ where: { id } })).body;
    const allowed = settings.purgeAllowed;
    settings.purgeAllowed = true;
    try {
      for (const userId of [t.customer.userId, t.courier.userId]) {
        const hold = await http()
          .post('/api/v1/admin/retention/holds')
          .set(admin)
          .send({ reason: 'Message test hold', scope: 'USER', userId })
          .expect(201);
        expect((await purge()).heldCount).toBeGreaterThanOrEqual(1);
        expect(await body(old.id)).toBe('Old words');
        await http()
          .post(`/api/v1/admin/retention/holds/${hold.body.data.id}/release`)
          .set(admin)
          .send({ reason: 'Test finished' })
          .expect(201);
      }
      expect((await purge()).deletedCount).toBeGreaterThanOrEqual(1);
      expect(await body(old.id)).toBeNull();
      expect(await body(young.id)).toBe('Old words');
      const staff = await http()
        .get(`/api/v1/admin/deliveries/${t.deliveryId}/messages`)
        .set(ops)
        .expect(200);
      expect(staff.body.data[0]).toMatchObject({ id: old.id, body: null });
    } finally {
      settings.purgeAllowed = allowed;
    }
  });
});
