import type { INestApplication } from '@nestjs/common';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import type { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { PolicyResolver } from '../../src/modules/configuration/configuration.public.js';
import {
  RETENTION_SETTINGS,
  type RetentionSettings,
} from '../../src/modules/retention/application/retention.settings.js';
import {
  RETENTION_POLICY_KEYS,
  RetentionService,
} from '../../src/modules/retention/application/retention.service.js';
import {
  RETENTION_QUEUE,
  RetentionJob,
} from '../../src/modules/retention/infrastructure/retention-job.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RETENTION_CATEGORIES } from '../../src/platform/retention/retention-targets.js';
import { redisOptionsFromUrl } from '../../src/platform/redis/redis-options.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { withoutCountry } from '../helpers/country-less-market.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

const DAY = 86_400;

/**
 * Retention (T-OPS-006, D-023) against real PostgreSQL: the purge boundary, per-market periods,
 * legal holds, the production gate, dry runs, concurrent runs, permissions and the constraints.
 * Pings are written with courier ids of this suite, so counts are asserted on those rows only.
 */
describe('Data retention (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let retention: RetentionService;
  let settings: RetentionSettings;
  let world: ReturnType<typeof marketplace>;
  let admin: Auth;
  let ops: Auth;
  let support: Auth;
  const http = () => world.http();
  const placed: string[] = [];

  /** A ping received `age` seconds ago, by the database clock. */
  const ping = async (courierId: string, age: number) => {
    const id = randomUUID();
    await prisma.$executeRaw`
      INSERT INTO courier_location_pings (id, courier_id, latitude, longitude, recorded_at, received_at)
      VALUES (${id}::uuid, ${courierId}::uuid, 12.78, 45.03,
              now(), now() - make_interval(secs => ${age}))`;
    return id;
  };
  const remaining = async (ids: string[]) =>
    (await prisma.courierLocationPing.findMany({ where: { id: { in: ids } } })).map((p) => p.id);
  const purge = () =>
    retention.run({ category: 'courier_location_pings', mode: 'PURGE', trigger: 'SCHEDULED' });
  const detail = (run: { details: unknown }, marketId: string | null) =>
    (run.details as { marketId: string | null; eligible: number; held: number; days: number }[])
      .filter((d) => d.marketId === marketId)
      .at(0);
  const place = async (body: object) => {
    const res = await http()
      .post('/api/v1/admin/retention/holds')
      .set(admin)
      .send({ reason: 'Retention test hold', ...body })
      .expect(201);
    placed.push(res.body.data.id);
    return res.body.data.id as string;
  };
  const release = (id: string, auth: Auth = admin) =>
    http()
      .post(`/api/v1/admin/retention/holds/${id}/release`)
      .set(auth)
      .send({ reason: 'Test finished' });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    retention = app.get(RetentionService);
    settings = app.get<RetentionSettings>(RETENTION_SETTINGS);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    admin = await world.staff('SUPER_ADMIN');
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
  });

  afterEach(async () => {
    // A hold left behind would keep other tests' rows.
    for (const id of placed.splice(0)) await release(id);
    settings.purgeAllowed = true;
    settings.batchSize = 1000;
  });

  afterAll(async () => {
    await app.close();
  });

  it('deletes only pings older than 30 days, and a second run finds nothing more', async () => {
    const courier = randomUUID();
    const older = await ping(courier, 30 * DAY + 120);
    const younger = await ping(courier, 30 * DAY - 120);
    const fresh = await ping(courier, 10);

    const run = await purge();
    expect(run.status).toBe('COMPLETED');
    expect(run.deletedCount).toBeGreaterThanOrEqual(1);
    expect((await remaining([older, younger, fresh])).sort()).toEqual([younger, fresh].sort());
    expect((await purge()).deletedCount).toBe(0);
    expect(
      await prisma.auditLog.count({ where: { action: 'retention.purged', resourceId: run.id } }),
    ).toBe(1);
  });

  it('a dry run reports the same rows and deletes nothing', async () => {
    await purge();
    const courier = randomUUID();
    const ids = [await ping(courier, 40 * DAY), await ping(courier, 41 * DAY)];

    const res = await http()
      .post('/api/v1/admin/retention/dry-runs')
      .set(ops)
      .send({ category: 'courier_location_pings' })
      .expect(201);
    expect(res.body.data).toHaveLength(1);
    expect(res.body.data[0]).toMatchObject({
      mode: 'DRY_RUN',
      status: 'COMPLETED',
      eligibleCount: 2,
      heldCount: 0,
      deletedCount: 0,
    });
    expect(await remaining(ids)).toHaveLength(2);

    const runs = await http().get('/api/v1/admin/retention/runs?limit=1').set(ops).expect(200);
    expect(runs.body.data[0].id).toBe(res.body.data[0].id);
  });

  it('a dry run of every category completes each run', async () => {
    const res = await http().post('/api/v1/admin/retention/dry-runs').set(ops).send({}).expect(201);
    expect(res.body.data.length).toBeGreaterThanOrEqual(2);
    for (const run of res.body.data) {
      expect(run).toMatchObject({ mode: 'DRY_RUN', status: 'COMPLETED', deletedCount: 0 });
    }
  });

  it('production without legal approval is blocked: counted, nothing deleted', async () => {
    const id = await ping(randomUUID(), 40 * DAY);
    settings.purgeAllowed = false;

    const run = await purge();
    expect(run).toMatchObject({ mode: 'PURGE', status: 'BLOCKED', deletedCount: 0 });
    expect(run.eligibleCount).toBeGreaterThanOrEqual(1);
    expect(await remaining([id])).toEqual([id]);
    const overview = await http().get('/api/v1/admin/retention').set(ops).expect(200);
    expect(overview.body.data.purgeAllowed).toBe(false);
  });

  it('a hold on a courier keeps their pings until it is released', async () => {
    await purge();
    const courier = await world.customer(); // any account can be the subject of a hold
    const held = await ping(courier.userId, 40 * DAY);
    const other = await ping(randomUUID(), 40 * DAY);
    const hold = await place({ scope: 'USER', userId: courier.userId });

    const run = await purge();
    expect(run).toMatchObject({ eligibleCount: 1, heldCount: 1, deletedCount: 1 });
    expect(await remaining([held, other])).toEqual([held]);

    await release(hold).expect(201);
    placed.length = 0;
    expect((await release(hold)).body.error.code).toBe('HOLD_ALREADY_RELEASED');
    await purge();
    expect(await remaining([held])).toEqual([]);
  });

  it('a market sets its own period; market, country and category holds are respected', async () => {
    const geo = await world.geography(ops);
    const courier = await world.courier(ops, geo.cityId);
    const id = await ping(courier.userId, 15 * DAY);

    await purge();
    expect(await remaining([id])).toEqual([id]); // 30 days by default

    await http()
      .put(
        `/api/v1/admin/policies/retention.courier_location_pings/scopes/MARKET?subjectId=${geo.marketId}`,
      )
      .set(admin)
      .send({ value: { days: 10 }, reason: 'Shorter period for the test', expectedRevision: 0 })
      .expect(200);
    const overview = await http().get('/api/v1/admin/retention').set(ops).expect(200);
    expect(overview.body.data.periods).toContainEqual(
      expect.objectContaining({ marketId: geo.marketId, days: 10, source: 'MARKET' }),
    );

    for (const hold of [
      { scope: 'MARKET', marketId: geo.marketId },
      { scope: 'COUNTRY', countryCode: 'YE' },
      { scope: 'PLATFORM', category: 'courier_location_pings' },
    ]) {
      const holdId = await place(hold);
      const run = await purge();
      expect(detail(run, geo.marketId)).toMatchObject({ days: 10, held: 1, eligible: 0 });
      expect(await remaining([id])).toEqual([id]);
      await release(holdId).expect(201);
      placed.length = 0;
    }

    const run = await purge();
    expect(detail(run, geo.marketId)).toMatchObject({ eligible: 1, held: 0 });
    expect(await remaining([id])).toEqual([]);
  });

  it('a market without a country is kept by any country hold on the category', async () => {
    const geo = await world.geography(ops);
    const courier = await world.courier(ops, geo.cityId);
    const id = await ping(courier.userId, 40 * DAY);
    await withoutCountry(geo.marketId, async () => {
      const elsewhere = await place({
        scope: 'COUNTRY',
        countryCode: 'YE',
        category: 'payment_webhook_payloads',
      });
      const hold = await place({ scope: 'COUNTRY', countryCode: 'YE' });
      const run = await purge();
      expect(detail(run, geo.marketId)).toMatchObject({ held: 1, eligible: 0 });
      expect(await remaining([id])).toEqual([id]);
      await release(hold).expect(201);
      // A hold on another category does not keep it.
      await purge();
      expect(await remaining([id])).toEqual([]);
      await release(elsewhere).expect(201);
      placed.length = 0;
    });
  });

  const newMarket = async () => {
    const code = `rt-${randomUUID().slice(0, 8)}`;
    const res = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({
        code,
        name: code,
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    return res.body.data.id as string;
  };

  it('reads the periods of every market with a number of queries that does not grow', async () => {
    const statements = async () => {
      // Every statement Prisma sends goes through the driver's query method.
      const client = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
      const original = client.query;
      let queries = 0;
      client.query = function (this: unknown, ...args) {
        queries += 1;
        return original.apply(this, args);
      };
      try {
        const periods = await retention.effective();
        return { queries, periods };
      } finally {
        client.query = original;
      }
    };
    const before = await statements();
    for (let i = 0; i < 5; i++) await newMarket();
    const after = await statements();

    expect(after.periods).toHaveLength(before.periods.length + 5 * RETENTION_CATEGORIES.length);
    expect(before.queries).toBeGreaterThan(0);
    expect(after.queries).toBe(before.queries);
    // The markets, then one per category.
    expect(after.queries).toBeLessThanOrEqual(RETENTION_CATEGORIES.length + 1);
  });

  it('batched periods match the one-at-a-time resolution, scheduled changes included', async () => {
    const overridden = await newMarket();
    const scheduled = await newMarket();
    const set = (marketId: string, body: object) =>
      http()
        .put(
          `/api/v1/admin/policies/retention.courier_location_pings/scopes/MARKET?subjectId=${marketId}`,
        )
        .set(admin)
        .send({ reason: 'Batch resolution test', expectedRevision: 0, ...body })
        .expect(200);
    await set(overridden, { value: { days: 11 } });
    // Retention periods cannot be scheduled through the API; resolution honours the date anyway.
    await prisma.policyRevision.create({
      data: {
        key: RETENTION_POLICY_KEYS.courier_location_pings,
        scope: 'MARKET',
        subjectId: scheduled,
        marketId: scheduled,
        revision: 1,
        value: { days: 12 },
        reason: 'Batch resolution test',
        effectiveFrom: new Date(Date.now() + DAY * 1000),
      },
    });

    const periods = await retention.effective(['courier_location_pings']);
    const of = (marketId: string) => periods.find((p) => p.marketId === marketId);
    expect(of(overridden)).toMatchObject({ days: 11, source: 'MARKET' });
    expect(of(scheduled)).toMatchObject({ days: 30, source: null }); // not yet in effect

    const policies = app.get(PolicyResolver);
    for (const period of periods) {
      const one = await policies.resolve(RETENTION_POLICY_KEYS.courier_location_pings, {
        marketId: period.marketId ?? undefined,
        countryCode: period.countryCode,
      });
      expect([period.marketId, period.days, period.source]).toEqual([
        period.marketId,
        one.value?.days,
        one.source?.scope ?? null,
      ]);
    }
  });

  it('concurrent runs with small batches delete every row exactly once', async () => {
    await purge();
    const courier = randomUUID();
    const ids: string[] = [];
    for (let i = 0; i < 25; i += 1) ids.push(await ping(courier, 40 * DAY + i));
    settings.batchSize = 4;

    const runs = await Promise.all([purge(), purge(), purge()]);
    expect(await remaining(ids)).toEqual([]);
    expect(runs.reduce((n, r) => n + r.deletedCount, 0)).toBe(25);
  });

  it('the worker schedules the nightly run, and its job purges', async () => {
    const env = app.get<AppEnv>(APP_ENV);
    const logger = { setContext: () => {}, error: () => {} } as unknown as PinoLogger;
    const id = await ping(randomUUID(), 40 * DAY);
    const queue = new Queue(RETENTION_QUEUE, { connection: redisOptionsFromUrl(env.REDIS_URL) });
    const job = new RetentionJob(retention, env, logger);
    try {
      await queue.obliterate({ force: true });
      await job.onApplicationBootstrap();
      const schedulers = await queue.getJobSchedulers();
      expect(schedulers).toHaveLength(1);
      expect(schedulers[0]).toMatchObject({ pattern: '0 1 * * *' });

      await queue.add('purge', {});
      for (let i = 0; i < 100 && (await remaining([id])).length > 0; i += 1) {
        await new Promise((resolve) => setTimeout(resolve, 100));
      }
      expect(await remaining([id])).toEqual([]);
    } finally {
      await job.beforeApplicationShutdown();
      await queue.obliterate({ force: true });
      await queue.close();
    }
  });

  it('only a super administrator manages holds and periods', async () => {
    await http().get('/api/v1/admin/retention').set(support).expect(403);
    const body = { scope: 'PLATFORM', reason: 'Not allowed' };
    await http().post('/api/v1/admin/retention/holds').set(ops).send(body).expect(403);
    await http()
      .put('/api/v1/admin/policies/retention.courier_location_pings/scopes/PLATFORM')
      .set(ops)
      .send({ value: { days: 10 }, reason: 'Not allowed', expectedRevision: 0 })
      .expect(403);
    const mismatch = await http()
      .post('/api/v1/admin/retention/holds')
      .set(admin)
      .send({ scope: 'MARKET', reason: 'No market named' })
      .expect(400);
    expect(mismatch.body.error.code).toBe('HOLD_SUBJECT_INVALID');
    await http()
      .post('/api/v1/admin/retention/holds')
      .set(admin)
      .send({ scope: 'USER', userId: randomUUID(), reason: 'Unknown account' })
      .expect(404);
  });

  it('the database keeps holds append-only and runs consistent', async () => {
    const id = await place({ scope: 'PLATFORM' });
    await expect(
      prisma.$executeRaw`UPDATE retention_holds SET reason = 'changed' WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/only allows releasing/);
    await expect(
      prisma.$executeRaw`DELETE FROM retention_holds WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/permission denied|only allows releasing/);
    await expect(
      prisma.$executeRaw`
        INSERT INTO retention_holds (id, scope, reason, created_by)
        VALUES (${randomUUID()}::uuid, 'MARKET', 'no subject', ${randomUUID()}::uuid)`,
    ).rejects.toThrow(/retention_holds_subject_check/);
    await expect(
      prisma.$executeRaw`
        INSERT INTO retention_runs (id, category, mode, trigger, deleted_count)
        VALUES (${randomUUID()}::uuid, 'courier_location_pings', 'DRY_RUN', 'MANUAL', 1)`,
    ).rejects.toThrow(/retention_runs_dry_run_check/);
  });
});
