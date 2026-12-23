import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, rand } from '../helpers/marketplace.js';

/** T-MOBILE-010: the filtered, paged store list of the customer home. */
interface Card {
  id: string;
  kind: string;
  addressText: string;
  location: { lat: number; lng: number };
  openNow: { open: boolean; reason: string };
  opensNext?: { inDays: number; dayOfWeek: number; time: string } | null;
  rating: { average: string; count: number } | null;
}

/** ~111 m of latitude per step, going north from the customer's point. */
const north = (steps: number) => ({ lat: CRATER.lat + steps * 0.001, lng: CRATER.lng });

describe('Store list: filters and paging (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let merchantId: string;
  const http = () => world.http();

  const get = (query: object) =>
    http()
      .get('/api/v1/stores')
      .query({ lat: CRATER.lat, lng: CRATER.lng, marketId: geo.marketId, ...query });
  const list = async (query: object) => {
    const res = await get(query).expect(200);
    return { items: res.body.data as Card[], next: res.body.meta.nextCursor as string | null };
  };
  /** Every page, in order. */
  const walk = async (query: object) => {
    const all: Card[] = [];
    let cursor: string | null = null;
    for (let page = 0; page < 100; page += 1) {
      const res: { items: Card[]; next: string | null } = await list({
        ...query,
        ...(cursor ? { cursor } : {}),
      });
      all.push(...res.items);
      cursor = res.next;
      if (!cursor) return all;
    }
    throw new Error('paging never ended');
  };

  interface Branch {
    at?: { lat: number; lng: number };
    status?: 'ACTIVE' | 'PAUSED' | 'SUSPENDED';
    kind?: string;
    merchantId?: string;
    /** Open all week unless false (no hours: closed, never opens). */
    open?: boolean;
    addressText?: string;
  }

  /** Branches written directly: hundreds through the API would take minutes. */
  async function branches(specs: Branch[]): Promise<string[]> {
    const rows = specs.map((s) => ({ ...s, id: randomUUID() }));
    await prisma.store.createMany({
      data: rows.map((s) => ({
        id: s.id,
        merchantId: s.merchantId ?? merchantId,
        cityId: geo.cityId,
        name: `Feed ${rand()}`,
        kind: s.kind ?? 'RESTAURANT',
        addressText: s.addressText ?? 'Crater, Queen Arwa Street',
        latitude: (s.at ?? CRATER).lat,
        longitude: (s.at ?? CRATER).lng,
        status: s.status ?? 'ACTIVE',
        deliveryMode: 'PLATFORM_ONLY' as const,
        inventoryMode: 'AVAILABILITY_ONLY' as const,
        prepTimeMinutes: 15,
        coverageMode: 'CITY_WIDE' as const,
      })),
    });
    await prisma.storeHours.createMany({
      data: rows
        .filter((s) => s.open !== false)
        .flatMap((s) =>
          Array.from({ length: 7 }, (_, dayOfWeek) => ({
            storeId: s.id,
            dayOfWeek,
            opensMinute: 0,
            closesMinute: 1440,
          })),
        ),
    });
    return rows.map((s) => s.id);
  }

  async function newMerchant(status: 'ACTIVE' | 'SUSPENDED' = 'ACTIVE') {
    const merchant = await prisma.merchant.create({
      data: { name: `Feed ${rand()}`, marketId: geo.marketId, status },
    });
    return merchant.id;
  }

  const rate = (storeId: string, average: number, count = 100) =>
    prisma.storeRatingAggregate.create({
      data: { storeId, ratingSum: BigInt(Math.round(average * count)), ratingCount: count },
    });

  /** A market of its own, so no other branch is in the list. */
  async function freshMarket() {
    geo = await world.geography(ops);
    // Test markets share one box; the newest is named in every request.
    merchantId = await newMerchant();
  }

  /** Every statement Prisma sends goes through the driver's query method. */
  async function statements<T>(work: () => Promise<T>) {
    const client = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
    const original = client.query;
    let queries = 0;
    client.query = function (this: unknown, ...args) {
      queries += 1;
      return original.apply(this, args);
    };
    const started = performance.now();
    try {
      const result = await work();
      return { result, queries, ms: performance.now() - started };
    } finally {
      client.query = original;
    }
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('orders open first, then nearest, then id, with no gap or repeat across pages', async () => {
    await freshMarket();
    const [far, near, twinA, twinB] = await branches([
      { at: north(30) },
      { at: north(1) },
      { at: north(5) },
      { at: north(5) },
    ]);
    const [closedNear, closedFar] = await branches([
      { at: north(0), open: false },
      { at: north(10), open: false },
    ]);
    const twins = [twinA!, twinB!].sort();
    const expected = [near, ...twins, far, closedNear, closedFar];

    for (const limit of [1, 2, 4, 6, 50]) {
      expect((await walk({ limit })).map((s) => s.id)).toEqual(expected);
    }
    const first = await list({ limit: 6 });
    expect(first.next).toBeNull();
    // A filter alone is paged too.
    expect((await list({ openNow: true })).items.map((s) => s.id)).toEqual(expected.slice(0, 4));
    expect((await list({ openNow: false })).items.map((s) => s.id)).toEqual(expected);
    expect((await walk({ openNow: true, limit: 3 })).map((s) => s.id)).toEqual(
      expected.slice(0, 4),
    );
  });

  it('without the new fields answers as before: by name, no paging', async () => {
    await freshMarket();
    await branches([{ at: north(1) }, { at: north(2), open: false }]);
    const res = await get({}).expect(200);
    expect(res.body.meta).not.toHaveProperty('nextCursor');
    const names = (res.body.data as { name: string }[]).map((s) => s.name);
    expect(names).toEqual([...names].sort());
    expect(res.body.data).toHaveLength(2);
    for (const card of res.body.data as Card[]) expect(card).not.toHaveProperty('opensNext');
  });

  it('never adds a branch the visibility rules hide, whatever the filters', async () => {
    await freshMarket();
    const [shown] = await branches([{}]);
    const suspendedMerchant = await newMerchant('SUSPENDED');
    const hidden = await branches([
      { status: 'PAUSED' },
      { status: 'SUSPENDED' },
      { merchantId: suspendedMerchant },
      { kind: 'PHARMACY' }, // offered in no market
    ]);
    for (const id of hidden) await rate(id, 5);
    await rate(shown!, 5);
    for (const query of [
      { limit: 50 },
      { openNow: true },
      { minRating: 4 },
      { openNow: true, minRating: 1, type: 'PHARMACY' },
    ]) {
      const ids = (await walk(query)).map((s) => s.id);
      expect(ids.filter((id) => hidden.includes(id))).toEqual([]);
    }
    expect((await list({ limit: 50 })).items.map((s) => s.id)).toEqual([shown]);
    expect((await list({ type: 'NOT_A_TYPE', limit: 5 })).items).toEqual([]);
  });

  it('judges open now by hours, closures and busy state, and says when a branch opens', async () => {
    await freshMarket();
    const [closed, temporarily, busy, never] = await branches([
      { at: north(1) },
      { at: north(2) },
      { at: north(3) },
      { at: north(4), open: false },
    ]);
    const hour = 3_600_000;
    const now = Date.now();
    await prisma.storeHours.deleteMany({ where: { storeId: closed! } });
    // Aden is UTC+3 all year. Opens at 09:00 on the Aden weekday two days from now.
    const day = (new Date(now + 3 * hour).getUTCDay() + 2) % 7;
    await prisma.storeHours.create({
      data: { storeId: closed!, dayOfWeek: day, opensMinute: 540, closesMinute: 600 },
    });
    const owner = await prisma.user.findFirstOrThrow({ select: { id: true } });
    await prisma.storeClosure.create({
      data: {
        storeId: temporarily!,
        startsAt: new Date(now - hour),
        endsAt: new Date(now + hour),
        reason: 'repairs',
        createdById: owner.id,
      },
    });
    await prisma.store.update({
      where: { id: busy! },
      data: { busyUntil: new Date(now + hour) },
    });

    expect((await list({ openNow: true })).items).toEqual([]);
    const cards = (await list({ limit: 10 })).items;
    expect(cards.map((c) => [c.id, c.openNow.reason])).toEqual([
      [closed, 'OUTSIDE_HOURS'],
      [temporarily, 'TEMPORARILY_CLOSED'],
      [busy, 'BUSY'],
      [never, 'OUTSIDE_HOURS'],
    ]);
    expect(cards[0]!.opensNext).toEqual({ inDays: 2, dayOfWeek: day, time: '09:00' });
    expect(cards[1]!.opensNext).not.toBeNull();
    expect(cards[2]!.opensNext).not.toBeNull();
    expect(cards[3]!.opensNext).toBeNull();
  });

  it('keeps only branches with a public rating of at least minRating', async () => {
    await freshMarket();
    const [good, edge, low, unrated, tooFew] = await branches(
      [1, 2, 3, 4, 5].map((n) => ({ at: north(n) })),
    );
    await rate(good!, 4.8);
    await rate(edge!, 4);
    await rate(low!, 3.9);
    await rate(tooFew!, 5, 1); // under the market's minimum count: no public rating

    expect((await list({ minRating: 4 })).items.map((s) => s.id)).toEqual([good, edge]);
    expect((await list({ minRating: 1 })).items.map((s) => s.id)).toEqual([good, edge, low]);
    expect((await list({ limit: 9 })).items.map((s) => s.id)).toEqual([
      good,
      edge,
      low,
      unrated,
      tooFew,
    ]);
    expect((await walk({ minRating: 4, limit: 1 })).map((s) => s.id)).toEqual([good, edge]);
  });

  it('orders a hidden address by its rounded point and never tells the exact one', async () => {
    await freshMarket();
    const code = `T_${rand()}`;
    const created = await http()
      .post('/api/v1/admin/store-types')
      .set(ops)
      .send({
        code,
        name: 'Home kitchen',
        nameAr: 'مطبخ منزلي',
        icon: 'home_kitchen',
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        hidesAddress: true,
      })
      .expect(201);
    await http()
      .put(`/api/v1/admin/store-types/${created.body.data.id}/markets/${geo.marketId}`)
      .set(ops)
      .send({ enabled: true })
      .expect(200);
    // Exactly at the customer, but its rounded point (12.78, 45.04) is about 360 m away.
    const [home] = await branches([
      { kind: code, at: CRATER, addressText: 'the Saeed family house' },
    ]);
    const [nearer] = await branches([{ at: north(2) }]);
    const res = await get({ limit: 10 }).expect(200);
    const cards = res.body.data as Card[];
    expect(cards.map((c) => c.id)).toEqual([nearer, home]);
    expect(cards[1]).toMatchObject({ addressText: '', location: { lat: 12.78, lng: 45.04 } });
    const cursor = (await list({ limit: 1 })).next!;
    expect(JSON.stringify(res.body)).not.toContain('Saeed');
    // The second page's cursor carries the hidden branch: its distance is to the rounded point.
    const page = await list({ limit: 2 });
    expect(page.next).toBeNull();
    const last = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
    expect(last[3]).toBe(nearer);
    await branches([{ at: north(20) }]);
    const afterHome = (await list({ limit: 2 })).next!;
    const [, , meters, id] = Buffer.from(afterHome, 'base64url').toString('utf8').split('|');
    expect(id).toBe(home);
    expect(Number(meters)).toBeGreaterThan(300);
  });

  it('refuses a cursor it did not write and values out of range', async () => {
    await freshMarket();
    for (const query of [
      { cursor: 'nonsense' },
      { cursor: Buffer.from('1|1|1|x').toString('base64url') },
    ]) {
      const res = await get(query).expect(400);
      expect(res.body.error.code).toBe('INVALID_CURSOR');
    }
    for (const query of [
      { limit: 0 },
      { limit: 51 },
      { minRating: 0 },
      { minRating: 6 },
      { openNow: 'maybe' },
    ]) {
      await get(query).expect(400);
    }
  });

  it('serves 300 branches page by page with a fixed number of queries', async () => {
    await freshMarket();
    const [rated] = await branches([
      { at: north(1) },
      { at: north(2) },
      { at: north(3), open: false },
    ]);
    await rate(rated!, 4.5);
    const few = await statements(() => list({ limit: 50, minRating: 1 }));
    const fewAll = await statements(() => list({ limit: 50 }));
    const ids = await branches(
      Array.from({ length: 297 }, (_, i) => ({ at: north(i % 60), open: i % 3 !== 0 })),
    );
    await prisma.storeRatingAggregate.createMany({
      data: ids.map((storeId) => ({ storeId, ratingSum: 450n, ratingCount: 100 })),
    });

    const many = await statements(() => list({ limit: 50, minRating: 1 }));
    const manyAll = await statements(() => list({ limit: 50 }));
    expect(many.result.items).toHaveLength(50);
    expect(many.queries).toBe(few.queries);
    expect(manyAll.queries).toBe(fewAll.queries);
    const unpaged = await statements(() => list({}));
    expect(unpaged.result.items).toHaveLength(100);
    expect(unpaged.queries).toBeLessThanOrEqual(manyAll.queries);

    const all = await statements(() => walk({ limit: 50 }));
    expect(all.result).toHaveLength(300);
    expect(new Set(all.result.map((s) => s.id)).size).toBe(300);
    const open = all.result.map((s) => s.openNow.open);
    expect(open).toEqual([...open].sort((a, b) => Number(b) - Number(a)));
    process.stdout.write(
      `300 branches: first page ${manyAll.ms.toFixed(0)} ms, ${manyAll.queries} queries; ` +
        `by name (100) ${unpaged.ms.toFixed(0)} ms, ${unpaged.queries} queries; ` +
        `6 pages ${all.ms.toFixed(0)} ms\n`,
    );
  });
});
