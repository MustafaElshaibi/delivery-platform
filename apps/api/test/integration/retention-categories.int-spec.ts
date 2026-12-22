import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { NotificationService } from '../../src/modules/notifications/application/notification.service.js';
import {
  RETENTION_SETTINGS,
  type RetentionSettings,
} from '../../src/modules/retention/application/retention.settings.js';
import { RetentionService } from '../../src/modules/retention/application/retention.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import {
  type RetentionCategory,
  RetentionTargetRegistry,
} from '../../src/platform/retention/retention-targets.js';
import { withoutCountry } from '../helpers/country-less-market.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const DAY = 86_400_000;
const ago = (days: number, extraMs = 0) => new Date(Date.now() - days * DAY - extraMs);
const NEAR = 120_000; // two minutes either side of a boundary

/**
 * The remaining retention purges (T-OPS-006, D-023) against real PostgreSQL: notification
 * content, verification message addresses, unneeded latest courier positions and audit rows.
 * Each test asserts on rows it created itself.
 */
describe('Data retention: further categories (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let retention: RetentionService;
  let settings: RetentionSettings;
  let notifications: NotificationService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let admin: Auth;
  let ops: Auth;
  const http = () => world.http();
  const placed: string[] = [];

  const purge = (category: RetentionCategory) =>
    retention.run({ category, mode: 'PURGE', trigger: 'SCHEDULED' });
  const dryRun = (category: RetentionCategory) =>
    retention.run({ category, mode: 'DRY_RUN', trigger: 'MANUAL' });
  const place = async (body: object) => {
    const res = await http()
      .post('/api/v1/admin/retention/holds')
      .set(admin)
      .send({ reason: 'Retention test hold', ...body })
      .expect(201);
    placed.push(res.body.data.id);
    return res.body.data.id as string;
  };
  const releaseAll = async () => {
    for (const id of placed.splice(0)) {
      await http()
        .post(`/api/v1/admin/retention/holds/${id}/release`)
        .set(admin)
        .send({ reason: 'Test finished' })
        .expect(201);
    }
  };
  const userId = async () => (await world.customer()).userId;

  const notification = async (user: string, createdAt: Date, readAt: Date | null = null) =>
    (
      await prisma.notification.create({
        data: {
          userId: user,
          app: 'CUSTOMER_APP',
          type: 'ORDER_ACCEPTED',
          data: { orderId: randomUUID() },
          sourceMessageId: randomUUID(),
          createdAt,
          readAt,
        },
      })
    ).id;
  const stored = (id: string) => prisma.notification.findUniqueOrThrow({ where: { id } });
  const erased = async (ids: string[]) =>
    Promise.all(ids.map(async (id) => (await stored(id)).erasedAt !== null));

  const challenge = async (user: string, createdAt: Date) =>
    (
      await prisma.verificationChallenge.create({
        data: {
          userId: user,
          purpose: 'CHANGE_EMAIL',
          channel: 'EMAIL',
          target: `old-${randomUUID()}@example.test`,
          codeHash: 'hash',
          sendStatus: 'SENT',
          expiresAt: createdAt,
          createdAt,
        },
      })
    ).id;
  const target = async (id: string) =>
    (await prisma.verificationChallenge.findUniqueOrThrow({ where: { id } })).target;

  /** Audit rows are stamped by the database; only the owner can write them into the past. */
  const oldAudit = async (
    days: number,
    row: { action: string; actorId?: string; resourceType?: string; resourceId?: string },
    extraMs = 0,
  ) => {
    const id = randomUUID();
    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query('ALTER TABLE audit_logs DISABLE TRIGGER "audit_logs_stamp_occurred_at"');
      await owner.query(
        `INSERT INTO audit_logs (id, occurred_at, actor_type, actor_id, action, resource_type, resource_id)
         VALUES ($1, $2, 'USER', $3, $4, $5, $6)`,
        [
          id,
          ago(days, extraMs),
          row.actorId ?? null,
          row.action,
          row.resourceType ?? 'user',
          row.resourceId ?? row.actorId ?? null,
        ],
      );
      await owner.query('ALTER TABLE audit_logs ENABLE TRIGGER "audit_logs_stamp_occurred_at"');
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
    return id;
  };
  const auditLeft = async (ids: string[]) =>
    (await prisma.auditLog.findMany({ where: { id: { in: ids } } })).map((r) => r.id).sort();

  /** A courier of a fresh market with a stored position `days` old. */
  const positioned = async (days: number, availability: 'OFFLINE' | 'AVAILABLE' = 'OFFLINE') => {
    const geo = await world.geography(ops);
    const courier = await world.courier(ops, geo.cityId);
    await prisma.courierProfile.update({
      where: { userId: courier.userId },
      data: { availability },
    });
    await prisma.courierLocation.upsert({
      where: { courierId: courier.userId },
      create: {
        courierId: courier.userId,
        latitude: 12.78,
        longitude: 45.03,
        recordedAt: ago(days),
        receivedAt: ago(days),
      },
      update: { receivedAt: ago(days) },
    });
    return { ...geo, courierId: courier.userId };
  };
  const hasPosition = async (courierId: string) =>
    (await prisma.courierLocation.count({ where: { courierId } })) === 1;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    retention = app.get(RetentionService);
    settings = app.get<RetentionSettings>(RETENTION_SETTINGS);
    notifications = app.get(NotificationService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    admin = await world.staff('SUPER_ADMIN');
    ops = await world.staff('OPS_ADMIN');
  });

  afterEach(async () => {
    await releaseAll();
    settings.purgeAllowed = true;
    settings.batchSize = 1000;
  });

  afterAll(async () => {
    await app.close();
  });

  it('erases notification content after 90 days, keeps the facts and stops listing it', async () => {
    const user = await userId();
    const reader = { userId: user, app: 'CUSTOMER_APP' as const };
    const old = await notification(user, ago(90, NEAR));
    const young = await notification(user, ago(90, -NEAR));
    const before = await stored(old);
    const device = await prisma.deviceToken.create({
      data: { userId: user, app: 'CUSTOMER_APP', platform: 'ANDROID', token: randomUUID() },
    });
    await prisma.pushDelivery.create({
      data: { notificationId: old, deviceTokenId: device.id, status: 'SENT' },
    });

    expect((await dryRun('notification_payloads')).eligibleCount).toBeGreaterThanOrEqual(1);
    expect(await erased([old, young])).toEqual([false, false]);
    expect((await notifications.list(reader)).items).toHaveLength(2);

    await purge('notification_payloads');
    expect(await erased([old, young])).toEqual([true, false]);
    expect(await stored(old)).toEqual({ ...before, data: {}, erasedAt: expect.any(Date) });
    expect(await prisma.pushDelivery.count({ where: { notificationId: old } })).toBe(1);
    const page = await notifications.list(reader);
    expect(page.items.map((i) => i.id)).toEqual([young]);
    expect(page.unreadCount).toBe(1);
    expect(await notifications.markAllRead(reader)).toEqual({ updated: 1 });
    // A client still holding the erased row's id as its cursor gets the next page, not an error.
    await expect(notifications.list(reader, { before: old })).resolves.toMatchObject({ items: [] });
    expect((await purge('notification_payloads')).deletedCount).toBe(0);
  });

  it('erases the address of an old code request and keeps the request', async () => {
    const user = await userId();
    const old = await challenge(user, ago(90, NEAR));
    const young = await challenge(user, ago(90, -NEAR));
    await dryRun('message_addresses');
    expect(await target(old)).toContain('@');

    await purge('message_addresses');
    expect(
      await prisma.verificationChallenge.findUniqueOrThrow({ where: { id: old } }),
    ).toMatchObject({ target: '', codeHash: null, sendStatus: 'SENT', purpose: 'CHANGE_EMAIL' });
    expect(await target(young)).toContain('@');
  });

  it('account, market and country holds keep notifications, addresses and positions', async () => {
    const user = await userId();
    const other = await userId();
    const mine = await notification(user, ago(100));
    const theirs = await notification(other, ago(100));
    const address = await challenge(user, ago(100));
    const geo = await world.geography(ops);

    await place({ scope: 'USER', userId: user });
    expect((await purge('notification_payloads')).heldCount).toBeGreaterThanOrEqual(1);
    await purge('message_addresses');
    expect(await erased([mine, theirs])).toEqual([false, true]);
    expect(await target(address)).toContain('@');
    await releaseAll();

    // These rows belong to no market: any market or country hold on the category keeps them all.
    for (const hold of [
      { scope: 'MARKET', marketId: geo.marketId },
      { scope: 'COUNTRY', countryCode: 'YE', category: 'notification_payloads' },
    ]) {
      await place(hold);
      expect((await purge('notification_payloads')).deletedCount).toBe(0);
      expect(await erased([mine])).toEqual([false]);
      await releaseAll();
    }
    await purge('notification_payloads');
    await purge('message_addresses');
    expect(await erased([mine])).toEqual([true]);
    expect(await target(address)).toBe('');
  });

  it('removes only positions of off-duty couriers past the period, by market period and hold', async () => {
    const gone = await positioned(1.01);
    const recent = await positioned(0.99);
    const onDuty = await positioned(30, 'AVAILABLE');
    const shorter = await positioned(3);
    await http()
      .put(
        `/api/v1/admin/policies/retention.courier_latest_positions/scopes/MARKET?subjectId=${shorter.marketId}`,
      )
      .set(admin)
      .send({ value: { days: 5 }, reason: 'Longer period for the test', expectedRevision: 0 })
      .expect(200);
    const held = await positioned(3);
    await place({ scope: 'USER', userId: held.courierId });

    await dryRun('courier_latest_positions');
    expect(await hasPosition(gone.courierId)).toBe(true);

    const run = await purge('courier_latest_positions');
    expect(run.heldCount).toBeGreaterThanOrEqual(1);
    expect(await hasPosition(gone.courierId)).toBe(false);
    for (const kept of [recent, onDuty, shorter, held]) {
      expect(await hasPosition(kept.courierId)).toBe(true);
    }
  });

  it('keeps a position in a market without a country while a country hold is active', async () => {
    const courier = await positioned(3);
    await withoutCountry(courier.marketId, async () => {
      await place({ scope: 'COUNTRY', countryCode: 'YE' });
      expect((await purge('courier_latest_positions')).heldCount).toBeGreaterThanOrEqual(1);
      expect(await hasPosition(courier.courierId)).toBe(true);
      await releaseAll();
      await purge('courier_latest_positions');
      expect(await hasPosition(courier.courierId)).toBe(false);
    });
  });

  it('keeps the position of a courier on a delivery, whatever their availability says', async () => {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, {
      online: true,
      location: { lat: 12.7795, lng: 45.0365 },
    });
    const order = await orders.placeOrder(priced.shop, priced.productId, {});
    await orders.merchant(priced.shop.owner, order.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: order.orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', orders.key())
      .send({})
      .expect(200);
    await prisma.courierProfile.update({
      where: { userId: courier.userId },
      data: { availability: 'OFFLINE' },
    });
    await prisma.courierLocation.update({
      where: { courierId: courier.userId },
      data: { receivedAt: ago(10) },
    });

    await purge('courier_latest_positions');
    expect(await hasPosition(courier.userId)).toBe(true);
  });

  it('purges only old security and profile view audit rows; everything else stays', async () => {
    const user = await userId();
    const gone = [
      await oldAudit(730, { action: 'auth.login_succeeded', actorId: user }, NEAR),
      await oldAudit(800, { action: 'admin.user_viewed', actorId: user }),
    ];
    const kept = [await oldAudit(730, { action: 'auth.login_succeeded', actorId: user }, -NEAR)];
    for (const action of [
      'auth.step_up',
      'user.role_granted',
      'order.viewed',
      'file.viewed',
      'settlement.payout_approved',
      'ledger.adjustment_approved',
      'delivery.incident_resolved',
      'retention.hold_placed',
      'something.added_later',
    ]) {
      kept.push(await oldAudit(3000, { action, actorId: user }));
    }

    const counted = await dryRun('audit_logs');
    expect(counted.eligibleCount).toBeGreaterThanOrEqual(2);
    expect(await auditLeft([...gone, ...kept])).toEqual([...gone, ...kept].sort());

    const run = await purge('audit_logs');
    expect(run.status).toBe('COMPLETED');
    expect(await auditLeft([...gone, ...kept])).toEqual(kept.sort());
    expect(
      await prisma.auditLog.count({ where: { action: 'retention.purged', resourceId: run.id } }),
    ).toBe(1);
  });

  it('a hold or an open case about the account keeps its audit rows', async () => {
    const heldUser = await userId();
    const caseUser = await userId();
    const free = await userId();
    const login = (actorId: string) => oldAudit(800, { action: 'auth.login_succeeded', actorId });
    const ofHeld = await login(heldUser);
    const ofCase = await login(caseUser);
    // A view of the account: the case is about the resource, not the staff actor.
    const viewOfCase = await oldAudit(800, {
      action: 'customer.profile_viewed',
      actorId: free,
      resourceId: caseUser,
    });
    const ofFree = await login(free);
    const ticket = await prisma.supportTicket.create({
      data: {
        requesterId: caseUser,
        requesterApp: 'CUSTOMER_APP',
        openedBy: caseUser,
        category: 'ACCOUNT',
        subject: 'Someone signed in as me',
      },
    });
    await place({ scope: 'USER', userId: heldUser, category: 'audit_logs' });

    const run = await purge('audit_logs');
    expect(run.heldCount).toBeGreaterThanOrEqual(3);
    expect(await auditLeft([ofHeld, ofCase, viewOfCase, ofFree])).toEqual(
      [ofHeld, ofCase, viewOfCase].sort(),
    );

    await releaseAll();
    const geo = await world.geography(ops);
    await place({ scope: 'MARKET', marketId: geo.marketId });
    expect((await purge('audit_logs')).deletedCount).toBe(0);
    await releaseAll();

    await prisma.supportTicket.update({
      where: { id: ticket.id },
      data: {
        status: 'CLOSED',
        closedAt: new Date(),
        resolvedAt: new Date(),
        resolvedBy: caseUser,
        resolutionNote: 'Resolved in the test',
      },
    });
    await purge('audit_logs');
    expect(await auditLeft([ofHeld, ofCase, viewOfCase])).toEqual([]);
  });

  it('the database refuses everybody else, and its own function keeps the rules', async () => {
    const user = await userId();
    const old = await oldAudit(800, { action: 'auth.login_succeeded', actorId: user });
    const step = await oldAudit(800, { action: 'auth.step_up', actorId: user });
    await expect(prisma.auditLog.delete({ where: { id: old } })).rejects.toThrow(
      /permission denied|append-only/,
    );
    await expect(
      prisma.$transaction(async (tx) => {
        await tx.$executeRawUnsafe("SET LOCAL app.audit_purge_in_progress = 'on'");
        await tx.auditLog.deleteMany({ where: { id: old } });
      }),
    ).rejects.toThrow(/permission denied/);
    await expect(
      prisma.auditLog.update({ where: { id: old }, data: { action: 'auth.login_failed' } }),
    ).rejects.toThrow(/permission denied|append-only/);
    await expect(
      prisma.$queryRaw`SELECT purge_audit_log_batch(now() - interval '364 days', 100)`,
    ).rejects.toThrow(/retention floor/);
    await expect(
      prisma.$queryRaw`SELECT purge_audit_log_batch(now() - interval '400 days', 10001)`,
    ).rejects.toThrow(/1 to 10000/);
    await expect(
      prisma.$queryRaw`SELECT purge_audit_logs(now() - interval '400 days')`,
    ).rejects.toThrow(/does not exist/);

    // Calling the function directly removes no more than the job may.
    await place({ scope: 'PLATFORM' });
    await prisma.$queryRaw`SELECT purge_audit_log_batch(now() - interval '400 days', 10000)`;
    expect(await auditLeft([old, step])).toEqual([old, step].sort());
    await releaseAll();
    await prisma.$queryRaw`SELECT purge_audit_log_batch(now() - interval '400 days', 10000)`;
    expect(await auditLeft([old, step])).toEqual([step]);
  });

  it('the database only lets notification content be erased, once, after 7 days', async () => {
    const user = await userId();
    const old = await notification(user, ago(100));
    const young = await notification(user, ago(6));
    await expect(
      prisma.notification.update({ where: { id: old }, data: { data: {} } }),
    ).rejects.toThrow(/only be marked read/);
    await expect(
      prisma.notification.update({
        where: { id: young },
        data: { data: {}, erasedAt: new Date() },
      }),
    ).rejects.toThrow(/after at least 7 days/);
    await expect(
      prisma.notification.update({ where: { id: old }, data: { erasedAt: new Date() } }),
    ).rejects.toThrow(/can only be erased/);
    await prisma.notification.update({
      where: { id: old },
      data: { data: {}, erasedAt: new Date() },
    });
    for (const data of [{ data: { orderId: 'back' } }, { erasedAt: null }]) {
      await expect(prisma.notification.update({ where: { id: old }, data })).rejects.toThrow(
        /only be marked read|erased/,
      );
    }
  });

  /** One overdue row of every new category, and how to tell whether it was purged. */
  const overdue = async () => {
    const user = await userId();
    const n = await notification(user, ago(100));
    const c = await challenge(user, ago(100));
    const p = await positioned(10);
    const a = await oldAudit(800, { action: 'auth.login_succeeded', actorId: user });
    return async () => [
      (await erased([n]))[0],
      (await target(c)) === '',
      !(await hasPosition(p.courierId)),
      (await auditLeft([a])).length === 0,
    ];
  };
  const NEW: RetentionCategory[] = [
    'notification_payloads',
    'message_addresses',
    'courier_latest_positions',
    'audit_logs',
  ];

  it('production without legal approval: every new category is blocked', async () => {
    const purged = await overdue();
    settings.purgeAllowed = false;
    for (const category of NEW) {
      const run = await purge(category);
      expect(run).toMatchObject({ status: 'BLOCKED', deletedCount: 0 });
      expect(run.eligibleCount).toBeGreaterThanOrEqual(1);
    }
    expect(await purged()).toEqual([false, false, false, false]);
  });

  it('parallel runs with small batches purge every row exactly once', async () => {
    for (const category of NEW) await purge(category);
    const user = await userId();
    for (let i = 0; i < 9; i += 1) {
      await notification(user, ago(100));
      await challenge(user, ago(100));
      await positioned(10);
      await oldAudit(800, { action: 'auth.login_succeeded', actorId: user });
    }
    settings.batchSize = 2;
    for (const category of NEW) {
      const runs = await Promise.all([purge(category), purge(category), purge(category)]);
      // A run that skips locked rows may stop early; a last run takes what is left.
      runs.push(await purge(category));
      expect([category, runs.reduce((sum, r) => sum + r.deletedCount, 0)]).toEqual([category, 9]);
    }
  });

  it('an interrupted run keeps what it committed, and the next run finishes', async () => {
    await purge('notification_payloads');
    const user = await userId();
    const ids: string[] = [];
    for (let i = 0; i < 5; i += 1) ids.push(await notification(user, ago(100 + i)));
    settings.batchSize = 2;
    const target = app.get(RetentionTargetRegistry).get('notification_payloads');
    const deleteBatch = target.deleteBatch.bind(target);
    let calls = 0;
    target.deleteBatch = (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('interrupted');
      return deleteBatch(...args);
    };
    try {
      await expect(purge('notification_payloads')).rejects.toThrow('interrupted');
    } finally {
      target.deleteBatch = deleteBatch;
    }
    const [failed] = await retention.runs(1, 'notification_payloads');
    expect(failed).toMatchObject({ status: 'FAILED', deletedCount: 2 });
    expect((await erased(ids)).filter(Boolean)).toHaveLength(2);

    expect((await purge('notification_payloads')).deletedCount).toBe(3);
    expect(await erased(ids)).toEqual([true, true, true, true, true]);
  });
});
