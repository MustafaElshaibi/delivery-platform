import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, rand } from '../helpers/marketplace.js';

/** T-WEB-009: the read-only audit log API on the real trail. */
describe('Audit log API (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let audit: AuditLogService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let opsId: string;
  /** A resource type of this run only: the database is shared with other suites. */
  const type = `t_${rand()}`;

  const http = () => world.http();
  const read = async (query: Record<string, string | number>, auth = ops) =>
    (await http().get('/api/v1/admin/audit-logs').query(query).set(auth).expect(200)).body.data as {
      items: {
        id: string;
        occurredAt: string;
        actorType: string;
        actorId: string | null;
        actorName: string | null;
        action: string;
        resourceId: string | null;
        requestId: string | null;
        metadata: Record<string, unknown>;
      }[];
      nextCursor: string | null;
      from: string | null;
    };
  const resources = async (query: Record<string, string | number>) =>
    (await read(query)).items.map((i) => i.resourceId).sort();

  const record = (resourceId: string, extra: Partial<Parameters<AuditLogService['record']>[0]>) =>
    audit.record({
      actorType: 'USER',
      actorId: opsId,
      action: 'test.done',
      resourceType: type,
      resourceId,
      ...extra,
    });

  /** The runtime role cannot back-date rows (the database stamps them); the owner can. */
  async function recordInThePast(resourceId: string, days: number) {
    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query('BEGIN');
      await owner.query('ALTER TABLE audit_logs DISABLE TRIGGER "audit_logs_stamp_occurred_at"');
      await owner.query(
        `INSERT INTO audit_logs (id, occurred_at, actor_type, action, resource_type, resource_id)
         VALUES ($1, now() - make_interval(days => $2), 'SYSTEM', 'test.old', $3, $4)`,
        [randomUUID(), days, type, resourceId],
      );
      await owner.query('ALTER TABLE audit_logs ENABLE TRIGGER "audit_logs_stamp_occurred_at"');
      await owner.query('COMMIT');
    } finally {
      await owner.end();
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    audit = app.get(AuditLogService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    opsId = (await http().get('/api/v1/me').set(ops).expect(200)).body.data.id;
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  it('is read by Operations, Finance and Super Admin only, and written by nobody', async () => {
    await read({}, await world.staff('FINANCE'));
    await read({}, await world.superAdmin());
    const path = '/api/v1/admin/audit-logs';
    await http()
      .get(path)
      .set(await world.staff('SUPPORT'))
      .expect(403);
    await http()
      .get(path)
      .set((await world.customer()).auth)
      .expect(403);
    await http().get(path).expect(401);
    for (const method of ['post', 'put', 'patch', 'delete'] as const) {
      await http()[method](path).set(ops).expect(404);
      await http()[method](`${path}/${randomUUID()}`).set(ops).expect(404);
    }
  });

  it('names the actor and filters by every field', async () => {
    const otherActor = randomUUID();
    const requestId = `req-${randomUUID()}`;
    await record('a', { action: 'zz_a.one', requestId });
    await record('b', { action: 'zzXa.two' });
    await record('c', { action: 'zz_a.one', actorId: otherActor });
    await record('d', { actorType: 'SYSTEM', actorId: null });

    const all = await read({ resourceType: type });
    const byId = Object.fromEntries(all.items.map((i) => [i.resourceId, i]));
    expect(byId.a).toMatchObject({ actorId: opsId, actorName: 'OPS_ADMIN', requestId });
    expect(byId.c).toMatchObject({ actorId: otherActor, actorName: null });
    expect(byId.d).toMatchObject({ actorType: 'SYSTEM', actorId: null, actorName: null });
    expect(Object.keys(byId.a!).sort()).toEqual(
      [
        'action',
        'actorId',
        'actorName',
        'actorType',
        'id',
        'metadata',
        'occurredAt',
        'requestId',
        'resourceId',
        'resourceType',
      ].sort(),
    );

    expect(await resources({ resourceType: type, actorId: otherActor })).toEqual(['c']);
    expect(await resources({ resourceType: type, action: 'zz_a.one' })).toEqual(['a', 'c']);
    // A prefix is literal text: `_` is not a wildcard.
    expect(await resources({ resourceType: type, action: 'zz_a.' })).toEqual(['a', 'c']);
    expect(await resources({ resourceType: type, action: 'zz_a' })).toEqual([]);
    expect(await resources({ requestId })).toEqual(['a']);
    expect(await resources({ resourceType: type, resourceId: 'b' })).toEqual(['b']);
  });

  it('pages newest first without skipping or repeating rows of one instant', async () => {
    const action = `page.${rand()}`;
    // One transaction: every row carries the same database time.
    await prisma.$transaction(async (tx) => {
      for (let i = 0; i < 5; i++) {
        await audit.record(
          { actorType: 'SYSTEM', action, resourceType: type, resourceId: `same-${i}` },
          tx,
        );
      }
    });
    await record('later', { action });
    const seen: { id: string; occurredAt: string; resourceId: string | null }[] = [];
    let cursor: string | null = null;
    let pages = 0;
    do {
      const page: Awaited<ReturnType<typeof read>> = await read({
        action,
        limit: 2,
        ...(cursor ? { cursor } : {}),
      });
      seen.push(...page.items);
      cursor = page.nextCursor;
      pages++;
    } while (cursor);
    expect(pages).toBe(3);
    expect(seen[0]!.resourceId).toBe('later');
    expect(new Set(seen.map((s) => s.id)).size).toBe(6);
    const keys = seen.map((s) => `${s.occurredAt} ${s.id}`);
    expect(keys).toEqual([...keys].sort().reverse());
  });

  it('looks at the last 7 days unless the caller narrows or widens it', async () => {
    await record('new-row', { action: 'range.new' });
    await recordInThePast('old-row', 10);
    const before = Date.now() - 7 * 86_400_000;
    const fallback = await read({ resourceType: type, limit: 100 });
    expect(fallback.items.map((i) => i.resourceId)).not.toContain('old-row');
    expect(fallback.items.map((i) => i.resourceId)).toContain('new-row');
    expect(Math.abs(new Date(fallback.from!).getTime() - before)).toBeLessThan(60_000);

    const day = (ago: number) => new Date(Date.now() - ago * 86_400_000).toISOString();
    expect(await resources({ resourceType: type, from: day(11), to: day(9) })).toEqual(['old-row']);
    // `to` alone moves the 7-day window with it.
    expect(await resources({ resourceType: type, to: day(9) })).toEqual(['old-row']);
    const byResource = await read({ resourceType: type, resourceId: 'old-row' });
    expect(byResource.items).toHaveLength(1);
    expect(byResource.from).toBeNull();
    // An offset names the same instant.
    const shifted = new Date(Date.now() - 11 * 86_400_000 + 3 * 3_600_000)
      .toISOString()
      .replace('Z', '+03:00');
    expect(await resources({ resourceType: type, from: shifted, to: day(9) })).toEqual(['old-row']);
  });

  it('never returns values stored under sensitive keys', async () => {
    await record('secretive', {
      metadata: {
        amountMinor: '1500',
        password: 'hunter2',
        nested: [{ token: 'abc.def', phone: '+967770000001', note: 'kept' }],
      },
    });
    const [row] = (await read({ resourceType: type, resourceId: 'secretive' })).items;
    expect(row?.metadata).toEqual({
      amountMinor: '1500',
      password: '[REDACTED]',
      nested: [{ token: '[REDACTED]', phone: '[REDACTED]', note: 'kept' }],
    });
  });

  it('refuses bad filters', async () => {
    const bad: Record<string, string | number>[] = [
      { actorId: 'me' },
      { action: 'a b' },
      { from: 'yesterday' },
      { from: '2026-05-02T00:00:00Z', to: '2026-05-01T00:00:00Z' },
      { limit: 101 },
      { limit: 0 },
      { cursor: 'garbage' },
      { actorType: 'SYSTEM' },
    ];
    for (const query of bad) {
      await http().get('/api/v1/admin/audit-logs').query(query).set(ops).expect(400);
    }
  });
});
