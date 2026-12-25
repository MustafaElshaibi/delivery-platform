import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { MerchantQueries } from '../../src/modules/merchants/application/merchant-queries.js';
import { NotificationRecorder } from '../../src/modules/notifications/application/notification-recorder.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderParties } from '../../src/modules/ordering/application/order-parties.js';
import { OrderReminders } from '../../src/modules/ordering/application/order-reminders.js';
import {
  ORDER_DEADLINES_QUEUE,
  OrderDeadlineScheduler,
} from '../../src/modules/ordering/infrastructure/order-deadlines.js';
import { TicketParties } from '../../src/modules/support/support.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { emptyEventBacklog } from '../helpers/integration-module.js';
import { type Auth, PASSWORD } from '../helpers/marketplace.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

const REMINDER = 'order.acceptance_reminder_due';

/**
 * T-ORDER-016 (D-006, D-116): the reminder to a store about an order it has not answered, the
 * member's and staff's lists of those orders, and the board that never drops one. Real API,
 * PostgreSQL and Redis; two real workers for the delivery of the reminder.
 */
describe('Unanswered orders (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let prisma: PrismaService;
  let reminders: OrderReminders;
  let lifecycle: OrderLifecycle;
  const http = () => w.http();

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    process.env.ORDER_SWEEP_INTERVAL_SECONDS = '5';
    app = await createTestApp();
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    w = await onlineWorld(app);
    prisma = app.get(PrismaService);
    lifecycle = app.get(OrderLifecycle);
    reminders = new OrderReminders(prisma, new OutboxWriter());
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
    delete process.env.ORDER_SWEEP_INTERVAL_SECONDS;
  });

  // ── fixtures ────────────────────────────────────────────────────────────────

  const cashOrder = () => w.order.placeOrder(w.shop, w.productId);
  const accept = (orderId: string, owner: Auth = w.shop.owner) =>
    w.order.merchant(owner, orderId, 'accept');

  /** The reminder time passes (the column the database trigger lets the application move). */
  const due = (orderId: string) =>
    prisma.$executeRaw`UPDATE orders SET reminder_at = now() - interval '1 second' WHERE id = ${orderId}::uuid`;

  const sent = async (orderId: string) => ({
    reminders: await prisma.orderReminder.count({ where: { orderId } }),
    events: await prisma.outboxMessage.count({
      where: { aggregateId: orderId, eventType: REMINDER },
    }),
  });
  const ONCE = { reminders: 1, events: 1 };
  const NOTHING = { reminders: 0, events: 0 };

  const notified = async (orderId: string) =>
    (
      await prisma.notification.findMany({
        where: { type: 'ORDER_AWAITING_ANSWER', data: { path: ['orderId'], equals: orderId } },
        select: { userId: true, app: true },
      })
    ).map((n) => `${n.app}:${n.userId}`);

  const eventOf = async (orderId: string): Promise<IntegrationEventJob> => {
    const m = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: orderId, eventType: REMINDER },
    });
    return {
      messageId: m.id,
      eventType: m.eventType,
      aggregateType: m.aggregateType,
      aggregateId: m.aggregateId,
      aggregateVersion: String(m.aggregateVersion),
      payload: m.payload as Record<string, unknown>,
      headers: {},
      occurredAt: m.createdAt.toISOString(),
    };
  };
  const record = async (orderId: string) => {
    const recorder = new NotificationRecorder(
      new EventHandlerRegistry(),
      new OrderParties(prisma),
      new OutboxWriter(),
      new TicketParties(prisma),
      new MerchantQueries(prisma),
    );
    const event = await eventOf(orderId);
    return prisma.$transaction((tx) => recorder.record(event, tx));
  };

  const userOf = async (auth: Auth) =>
    (await http().get('/api/v1/me').set(auth).expect(200)).body.data.id as string;

  /** A member invited by the owner and signed in to the portal. */
  async function member(
    shop: { merchantId: string; owner: Auth },
    role: 'STAFF' | 'MANAGER',
    storeIds: string[],
  ) {
    const email = `member-${randomUUID().slice(0, 12)}@example.test`;
    const invitation = await http()
      .post(`/api/v1/merchant/merchants/${shop.merchantId}/invitations`)
      .set(shop.owner)
      .send({ email, role, allBranches: false, storeIds })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: invitation.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    return { auth, userId: await userOf(auth) };
  }

  const waitingFor = async (auth: Auth) =>
    (await http().get('/api/v1/merchant/orders/waiting').set(auth).expect(200)).body.data as {
      orderId: string;
      orderNumber: string;
      storeId: string;
      secondsToAccept: number;
      secondsToReminder: number;
    }[];

  async function asOwner<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
    const db = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await db.connect();
    try {
      return await work(db);
    } finally {
      await db.end();
    }
  }

  const workers = async (count: number): Promise<TestingModule[]> =>
    Promise.all(
      Array.from({ length: count }, async () => {
        const module = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
        await module.init();
        return module;
      }),
    );

  async function until(done: () => Promise<boolean>, ms = 30_000): Promise<void> {
    const end = Date.now() + ms;
    while (!(await done())) {
      if (Date.now() > end) throw new Error('Timed out');
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }

  // ── the reminder ────────────────────────────────────────────────────────────

  it('sends once, when the saved time passes, to the members who may answer and nobody else', async () => {
    const merchantId = w.shop.merchantId;
    const second = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(w.ops)
      .send({
        name: 'Second branch',
        kind: 'RESTAURANT',
        cityId: w.geo.cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: { lat: 12.78, lng: 45.03 },
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    const here = await member(w.shop, 'STAFF', [w.shop.storeId]);
    const elsewhere = await member(w.shop, 'STAFF', [second.body.data.id as string]);
    const other = await w.world.merchantWithStore(w.ops, w.geo);
    const owner = await userOf(w.shop.owner);

    const { orderId, orderNumber } = await cashOrder();
    expect(await reminders.remindOne(orderId)).toBe(false); // not due yet
    await reminders.remindDue();
    expect(await sent(orderId)).toEqual(NOTHING);

    await due(orderId);
    expect(await reminders.remindOne(orderId)).toBe(true);
    expect(await reminders.remindOne(orderId)).toBe(false); // a retried job
    await reminders.remindDue(); // the sweep
    expect(await sent(orderId)).toEqual(ONCE);

    await record(orderId);
    expect((await notified(orderId)).sort()).toEqual(
      [`MERCHANT_WEB:${owner}`, `MERCHANT_WEB:${here.userId}`].sort(),
    );
    expect(await record(orderId)).toEqual([]); // redelivered

    const inApp = await http().get('/api/v1/me/notifications').set(here.auth).expect(200);
    expect(inApp.body.data.items[0]).toMatchObject({
      type: 'ORDER_AWAITING_ANSWER',
      data: { orderId, orderNumber, storeId: w.shop.storeId },
    });

    // The portal's alert: this branch's members see it, the others see nothing.
    for (const auth of [w.shop.owner, here.auth]) {
      const list = await waitingFor(auth);
      expect(list.find((o) => o.orderId === orderId)).toMatchObject({
        orderNumber,
        storeId: w.shop.storeId,
        secondsToReminder: 0,
      });
    }
    for (const auth of [elsewhere.auth, other.owner]) {
      expect((await waitingFor(auth)).filter((o) => o.orderId === orderId)).toEqual([]);
      const theirs = await http().get('/api/v1/me/notifications').set(auth).expect(200);
      expect(theirs.body.data.items).toEqual([]);
      await http().get(`/api/v1/merchant/orders?storeId=${w.shop.storeId}`).set(auth).expect(404);
    }
    const customer = await w.world.customer();
    await http().get('/api/v1/merchant/orders/waiting').set(customer.auth).expect(403);
    await http().get('/api/v1/merchant/orders/waiting').expect(401);

    await accept(orderId).expect(200);
    expect((await waitingFor(w.shop.owner)).filter((o) => o.orderId === orderId)).toEqual([]);
  });

  it('sends nothing once the order is answered, ended or past its deadline', async () => {
    const ended: Record<string, (orderId: string, customer: { auth: Auth }) => Promise<unknown>> = {
      accepted: (id) => accept(id).expect(200),
      rejected: (id) =>
        w.order.merchant(w.shop.owner, id, 'reject', { reasonCode: 'TOO_BUSY' }).expect(200),
      cancelled: (id, c) =>
        http()
          .post(`/api/v1/orders/${id}/cancel`)
          .set(c.auth)
          .set('Idempotency-Key', `k-${randomUUID()}`)
          .send({})
          .expect(200),
      expired: async (id) => {
        await prisma.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${id}::uuid`;
        expect(await lifecycle.expireOne(id)).toBe(true);
      },
      'past its deadline, not yet expired': (id) =>
        prisma.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${id}::uuid`,
    };
    for (const [name, end] of Object.entries(ended)) {
      const { orderId, customer } = await cashOrder();
      await due(orderId);
      await end(orderId, customer);
      expect([name, await reminders.remindOne(orderId)]).toEqual([name, false]);
      await reminders.remindDue();
      expect([name, await sent(orderId)]).toEqual([name, NOTHING]);
      await lifecycle.expireOne(orderId);
    }
  });

  it('an answer at the same moment wins: the reminder waits for it and sends nothing', async () => {
    const { orderId } = await cashOrder();
    await due(orderId);
    await asOwner(async (db) => {
      // An acceptance in progress: the row is locked and changed but not yet committed.
      await db.query('BEGIN');
      await db.query(
        `UPDATE orders SET status = 'ACCEPTED', version = version + 1 WHERE id = $1::uuid`,
        [orderId],
      );
      let settled = false;
      const reminding = reminders.remindOne(orderId).finally(() => (settled = true));
      await new Promise((resolve) => setTimeout(resolve, 300));
      expect(settled).toBe(false); // it waits for the lock
      await db.query('COMMIT');
      expect(await reminding).toBe(false);
    });
    expect(await sent(orderId)).toEqual(NOTHING);
  });

  it('records no notification for an answer that arrived after the reminder', async () => {
    const { orderId } = await cashOrder();
    await due(orderId);
    expect(await reminders.remindOne(orderId)).toBe(true);
    await accept(orderId).expect(200);
    expect(await record(orderId)).toEqual([]);
    expect(await notified(orderId)).toEqual([]);
  });

  it('accept and reminder racing: the order is accepted, and never reminded twice', async () => {
    for (let i = 0; i < 4; i += 1) {
      const { orderId } = await cashOrder();
      await due(orderId);
      const [response, reminded] = await Promise.all([
        accept(orderId),
        reminders.remindOne(orderId),
      ]);
      expect(response.status).toBe(200);
      expect(await sent(orderId)).toEqual(reminded ? ONCE : NOTHING);
      if (reminded) {
        expect(await record(orderId)).toEqual([]); // nothing reaches the store after its answer
      }
    }
  });

  it('suspended merchants and removed members are not told', async () => {
    const other = await w.world.merchantWithStore(w.ops, w.geo);
    const gone = await member(other, 'MANAGER', [other.storeId]);
    const queries = new MerchantQueries(prisma);
    expect((await queries.orderHandlers(other.storeId)).sort()).toContain(gone.userId);
    await prisma.merchantMember.updateMany({
      where: { userId: gone.userId },
      data: { status: 'REMOVED' },
    });
    expect(await queries.orderHandlers(other.storeId)).not.toContain(gone.userId);
    await http()
      .post(`/api/v1/admin/merchants/${other.merchantId}/status`)
      .set(w.ops)
      .send({ status: 'SUSPENDED', reason: 'test' })
      .expect(200);
    expect(await queries.orderHandlers(other.storeId)).toEqual([]);
    expect(await waitingFor(other.owner)).toEqual([]);
  });

  it('an online order is reminded after its payment made it PLACED, not before', async () => {
    const { orderId, customer } = await w.placeOnline();
    await reminders.remindDue();
    expect(await reminders.remindOne(orderId)).toBe(false); // AWAITING_PAYMENT
    expect((await waitingFor(w.shop.owner)).filter((o) => o.orderId === orderId)).toEqual([]);

    await w.checkout(customer, orderId).expect(200);
    const attempt = await prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId } },
    });
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    const { OnlinePaymentsService } = await import('../../src/modules/payments/payments.public.js');
    await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');

    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(order.status).toBe('PLACED');
    expect(order.reminderAt!.getTime() - order.placedAt!.getTime()).toBe(3 * 60_000);
    // The same `order.placed` event as a cash order: one reminder job and one expiry job.
    const placed = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: orderId, eventType: 'order.placed' },
    });
    const scheduler = new OrderDeadlineScheduler(
      new EventHandlerRegistry(),
      app.get<AppEnv>(APP_ENV),
    );
    try {
      const event = {
        messageId: placed.id,
        eventType: 'order.placed',
        aggregateType: 'order',
        aggregateId: orderId,
        aggregateVersion: '1',
        payload: placed.payload as Record<string, unknown>,
        headers: {},
        occurredAt: new Date().toISOString(),
      };
      await scheduler.handle(event);
      await scheduler.handle(event);
      const job = await scheduler.queue.getJob(`remind-${orderId}`);
      expect([job?.name, job?.data]).toEqual(['remind', { orderId }]);
      expect(job?.opts.delay).toBeGreaterThan(2 * 60_000);
      expect(job?.opts.delay).toBeLessThanOrEqual(3 * 60_000 + 1000);
      await job?.remove();
      await (await scheduler.queue.getJob(`expire-${orderId}`))?.remove();
    } finally {
      await scheduler.onApplicationShutdown();
    }

    await due(orderId);
    expect(await reminders.remindOne(orderId)).toBe(true);
    expect(await sent(orderId)).toEqual(ONCE);
    await accept(orderId).expect(200);
  });

  it('waits for the customer while an amendment is pending (D-120)', async () => {
    await w.order.setPolicy(w.ops, 'ordering.amendments', 'MARKET', w.geo.marketId, {
      responseSeconds: 300,
      onExpiry: 'CANCEL',
    });
    const grocery = await w.world.merchantWithStore(w.ops, w.geo, { kind: 'GROCERY' });
    const category = await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/categories`)
      .set(grocery.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/products`)
      .set(grocery.owner)
      .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
      .expect(201);
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    await http()
      .post(
        `/api/v1/merchant/stores/${grocery.storeId}/inventory/${stock.body.data[0].itemId}/adjust`,
      )
      .set(grocery.owner)
      .send({ onHand: 20, reason: 'Delivery received' })
      .expect(201);
    const { orderId } = await w.order.placeOrder(grocery, product.body.data.id as string, {
      quantity: 2,
      missingItemsPolicy: 'ASK_ME',
    });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId } });
    await w.order
      .merchant(grocery.owner, orderId, 'unavailable-items', {
        items: [{ orderItemId: item.id, unavailableQuantity: 1 }],
      })
      .expect(200);
    await due(orderId);

    expect(await reminders.remindOne(orderId)).toBe(false);
    await reminders.remindDue();
    expect(await sent(orderId)).toEqual(NOTHING);
    expect(await waitingFor(grocery.owner)).toEqual([]);
  });

  // ── two workers ─────────────────────────────────────────────────────────────

  it('after the workers were stopped, two of them send each reminder once', async () => {
    await emptyEventBacklog(prisma);
    const missed = [await cashOrder(), await cashOrder(), await cashOrder()];
    const answered = await cashOrder();
    for (const o of [...missed, answered]) await due(o.orderId);
    await accept(answered.orderId).expect(200);
    const owner = await userOf(w.shop.owner);

    const running = await workers(2);
    try {
      // Also the delayed job's path: both workers consume the queue, and both sweep.
      const scheduler = running[0]!.get(OrderDeadlineScheduler);
      expect(scheduler.queue.name).toBe(ORDER_DEADLINES_QUEUE);
      for (const o of missed) {
        await scheduler.queue.add('remind', { orderId: o.orderId }, { jobId: randomUUID() });
        await scheduler.queue.add('remind', { orderId: o.orderId }, { jobId: randomUUID() });
      }
      for (const o of missed) {
        await until(async () => (await notified(o.orderId)).includes(`MERCHANT_WEB:${owner}`));
      }
      // Past the next sweep of both workers: still once.
      await new Promise((resolve) => setTimeout(resolve, 6000));
      for (const o of missed) {
        expect(await sent(o.orderId)).toEqual(ONCE);
        const told = await notified(o.orderId);
        expect(new Set(told).size).toBe(told.length);
      }
      expect(await sent(answered.orderId)).toEqual(NOTHING);
    } finally {
      await Promise.all(running.map((module) => module.close()));
    }
    for (const o of missed) await accept(o.orderId).expect(200);
  }, 90_000);

  // ── the board and the staff list ────────────────────────────────────────────

  it('the board shows every waiting order first, however many newer orders there are', async () => {
    const shop = await w.world.merchantWithStore(w.ops, w.geo);
    const category = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: category.body.data.id, name: 'Kofta', priceMinor: '120000' })
      .expect(201);
    const template = await w.order.placeOrder(shop, product.body.data.id as string);
    // Copies of one real order (test only): 104 more waiting, and 110 newer finished ones.
    const copies = (db: pg.Client, count: number, patch: string) =>
      db.query(
        `INSERT INTO orders
         SELECT (jsonb_populate_record(o, jsonb_build_object(
                   'id', gen_random_uuid(), 'quote_id', gen_random_uuid(),
                   'idempotency_key', gen_random_uuid()::text,
                   'order_number', next_order_number()) || ${patch})).*
           FROM orders o, generate_series(1, ${count}) AS n
          WHERE o.id = $1::uuid`,
        [template.orderId],
      );
    await asOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      // Each later copy is due sooner, and all of them are older than the finished ones.
      await copies(
        db,
        104,
        `jsonb_build_object('created_at', now() - interval '1 hour',
           'acceptance_deadline', now() + make_interval(secs => 600 - n))`,
      );
      await copies(
        db,
        110,
        `jsonb_build_object('status', 'COMPLETED', 'created_at', now() + interval '1 minute')`,
      );
      await db.query('COMMIT');
    });
    try {
      const board = (
        await http()
          .get(`/api/v1/merchant/orders?storeId=${shop.storeId}`)
          .set(shop.owner)
          .expect(200)
      ).body.data as { id: string; status: string; acceptanceDeadline: string }[];
      const waiting = board.filter((o) => o.status === 'PLACED');
      expect(waiting).toHaveLength(105);
      expect(board.slice(0, 105)).toEqual(waiting);
      const deadlines = waiting.map((o) => Date.parse(o.acceptanceDeadline));
      expect(deadlines).toEqual([...deadlines].sort((a, b) => a - b));
      expect(board.slice(105).map((o) => o.status)).toEqual(Array(100).fill('COMPLETED'));

      const onlyPlaced = await http()
        .get(`/api/v1/merchant/orders?storeId=${shop.storeId}&status=PLACED`)
        .set(shop.owner)
        .expect(200);
      expect(onlyPlaced.body.data).toHaveLength(105);
      // The alert read is capped, most urgent first.
      const alert = await waitingFor(shop.owner);
      expect(alert).toHaveLength(50);
      expect(alert[0]!.orderId).toBe(waiting[0]!.id);
    } finally {
      // The copies have no money records: they must not stay for any sweep to expire.
      await asOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query(`DELETE FROM orders WHERE store_id = $1::uuid AND id <> $2::uuid`, [
          shop.storeId,
          template.orderId,
        ]);
        await db.query('COMMIT');
      });
    }
  });

  it('staff with orders.read see the unanswered orders, overdue first; the phone is for Operations and Support (D-121)', async () => {
    const shop = await w.world.merchantWithStore(w.ops, w.geo);
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}`)
      .set(shop.owner)
      .send({ phone: '+967770000111' })
      .expect(200);
    const sooner = await cashOrder();
    const overdue = await cashOrder();
    const answered = await cashOrder();
    await accept(answered.orderId).expect(200);
    await prisma.$executeRaw`UPDATE orders SET acceptance_deadline = now() + interval '60 seconds' WHERE id = ${sooner.orderId}::uuid`;
    await prisma.$executeRaw`UPDATE orders SET reminder_at = now() - interval '1 second', acceptance_deadline = now() + interval '90 seconds' WHERE id = ${overdue.orderId}::uuid`;

    const list = (auth: Auth) => http().get('/api/v1/admin/orders/awaiting-answer').set(auth);
    const ours = [sooner.orderId, overdue.orderId, answered.orderId];
    const rows = async (auth: Auth) => {
      const body = (await list(auth).expect(200)).body.data;
      return {
        visible: body.storePhoneVisible as boolean,
        items: (body.items as { id: string }[]).filter((o) => ours.includes(o.id)),
      };
    };

    const ops = await rows(w.ops);
    expect(ops.visible).toBe(true);
    expect(ops.items).toEqual([
      expect.objectContaining({ id: overdue.orderId, reminderDue: true }),
      expect.objectContaining({ id: sooner.orderId, reminderDue: false }),
    ]);
    // Exactly these fields: no customer data.
    expect(Object.keys(ops.items[0]!).sort()).toEqual([
      'deliveryWindow',
      'id',
      'orderNumber',
      'placedAt',
      'reminderDue',
      'secondsToAccept',
      'storeId',
      'storeName',
      'storePhone',
    ]);

    // The default shop's phone is not this shop's: ask about an order of the shop with a phone.
    const theirs = await w.order.placeOrder(
      shop,
      (
        await http()
          .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
          .set(shop.owner)
          .send({
            categoryId: (
              await http()
                .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
                .set(shop.owner)
                .send({ name: 'Mains' })
                .expect(201)
            ).body.data.id,
            name: 'Kofta',
            priceMinor: '120000',
          })
          .expect(201)
      ).body.data.id as string,
    );
    ours.push(theirs.orderId);
    const phoneFor = async (auth: Auth) =>
      (await rows(auth)).items.find((o) => o.id === theirs.orderId) as
        { storePhone: string | null } | undefined;
    expect((await phoneFor(w.ops))?.storePhone).toBe('+967770000111');
    const support = await w.world.staff('SUPPORT');
    expect((await rows(support)).visible).toBe(true);
    expect((await phoneFor(support))?.storePhone).toBe('+967770000111');
    const finance = await w.world.staff('FINANCE');
    expect((await rows(finance)).visible).toBe(false);
    expect((await phoneFor(finance))?.storePhone).toBeNull();

    const customer = await w.world.customer();
    await list(customer.auth).expect(403);
    await list(shop.owner).expect(403);
    await http().get('/api/v1/admin/orders/awaiting-answer').expect(401);

    for (const id of [sooner.orderId, overdue.orderId]) await accept(id).expect(200);
    await accept(theirs.orderId, shop.owner).expect(200);
  });
});
