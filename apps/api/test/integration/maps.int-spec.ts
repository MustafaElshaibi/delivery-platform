import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/** T-GEO-010: map providers as a policy, chosen with maps.manage; the public part is tiles only. */
describe('Map providers (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let admin: Auth;
  let ops: Auth;
  const http = () => world.http();
  const PATH = '/api/v1/admin/policies/maps.providers/scopes/PLATFORM';
  const OFF = { provider: null, enabled: false, attribution: null, cacheTtlSeconds: null };
  const value = (urlTemplate: string) => ({
    tiles: {
      provider: 'self_hosted',
      enabled: true,
      attribution: '© OpenStreetMap contributors',
      cacheTtlSeconds: 86400,
      urlTemplate,
    },
    geocoding: OFF,
    reverseGeocoding: OFF,
    routing: { ...OFF, provider: 'osrm' },
    travelTime: OFF,
  });

  async function set(auth: Auth, next: object | null) {
    const view = (await http().get(PATH).set(admin).expect(200)).body.data;
    return http()
      .put(PATH)
      .set(auth)
      .send({ value: next, reason: 'Map test', expectedRevision: view.revision });
  }
  const tiles = async () => (await http().get('/api/v1/maps/tiles').expect(200)).body.data;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
    expect((await set(admin, null)).status).toBe(200);
  });

  afterAll(async () => {
    await set(admin, null);
    await app.close();
  });

  it('shows no tiles by default and lists the providers to staff only', async () => {
    expect(await tiles()).toEqual({
      enabled: false,
      urlTemplate: null,
      styledUrlTemplate: null,
      vectorStyleUrl: null,
      attribution: null,
      cacheTtlSeconds: null,
      minZoom: null,
      maxZoom: null,
      bounds: null,
      searchEnabled: false,
    });
    await http().get('/api/v1/admin/maps/providers').expect(401);
    const list = (await http().get('/api/v1/admin/maps/providers').set(ops).expect(200)).body.data;
    expect(list.map((p: { id: string }) => p.id)).toContain('osrm');
  });

  it('only maps.manage changes it; bad addresses are refused; the change is audited', async () => {
    const good = value('https://tiles.example.com/{z}/{x}/{y}.png');
    expect((await set(ops, good)).status).toBe(403);
    const bad = await set(admin, value('https://tile.openstreetmap.org/{z}/{x}/{y}.png'));
    expect(bad.status).toBe(400);
    expect(bad.body.error.code).toBe('POLICY_VALUE_INVALID');
    expect((await set(admin, good)).status).toBe(200);

    expect(await tiles()).toEqual({
      enabled: true,
      urlTemplate: good.tiles.urlTemplate,
      styledUrlTemplate: null,
      vectorStyleUrl: null,
      attribution: good.tiles.attribution,
      cacheTtlSeconds: 86400,
      // Saved without them, as before T-MOBILE-009: nothing is guessed.
      minZoom: null,
      maxZoom: null,
      bounds: null,
      searchEnabled: false,
    });
    const audit = await prisma.auditLog.findFirst({
      where: {
        action: 'policy.changed',
        resourceType: 'policy',
        metadata: { path: ['key'], equals: 'maps.providers' },
      },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({ key: 'maps.providers' });
  });

  it('returns the source zooms and bounds, and refuses impossible ones', async () => {
    const base = value('https://tiles.example.com/{z}/{x}/{y}.png');
    const area = { west: 44.75, south: 12.7, east: 45.25, north: 13.05 };
    for (const patch of [{ minZoom: 17, maxZoom: 16 }, { bounds: { ...area, east: 44 } }]) {
      const res = await set(admin, { ...base, tiles: { ...base.tiles, ...patch } });
      expect(res.status).toBe(400);
      expect(res.body.error.code).toBe('POLICY_VALUE_INVALID');
    }
    const next = { ...base, tiles: { ...base.tiles, minZoom: 8, maxZoom: 16, bounds: area } };
    expect((await set(admin, next)).status).toBe(200);
    expect(await tiles()).toMatchObject({ minZoom: 8, maxZoom: 16, bounds: area });
  });

  it('fills the chosen design into both addresses; an unknown design is refused', async () => {
    const base = value('https://files.example.com/v1-{design}-{style}/{z}/{x}/{y}.png');
    const vectorStyleUrl = 'https://files.example.com/v1/{design}-{style}.json';
    const choose = (design?: string) =>
      set(admin, { ...base, tiles: { ...base.tiles, vectorStyleUrl, ...(design && { design }) } });
    expect((await choose('google')).body.error.code).toBe('POLICY_VALUE_INVALID');
    for (const design of [undefined, 'wassel', 'delivery', 'mono']) {
      expect((await choose(design)).status).toBe(200);
      const name = design ?? 'streets';
      expect(await tiles()).toMatchObject({
        urlTemplate: `https://files.example.com/v1-${name}-light-ar/{z}/{x}/{y}.png`,
        styledUrlTemplate: `https://files.example.com/v1-${name}-{style}/{z}/{x}/{y}.png`,
        vectorStyleUrl: `https://files.example.com/v1/${name}-{style}.json`,
      });
    }
  });

  it('gives each city its own map, chosen by city, market or a place near it', async () => {
    const name = (n: string) => value(`https://files.example.com/${n}/{z}/{x}/{y}.png`);
    const asks = async (query: string) =>
      (await http().get(`/api/v1/maps/tiles?${query}`).expect(200)).body.data.urlTemplate;
    const put = (scope: string, subjectId: string, next: object | null, expectedRevision: number) =>
      http()
        .put(`/api/v1/admin/policies/maps.providers/scopes/${scope}?subjectId=${subjectId}`)
        .set(admin)
        .send({ value: next, reason: 'City map', expectedRevision });
    // Its own piece of sea: areas of earlier runs lie elsewhere.
    const lat = Math.round((-60 + Math.random() * 40) * 100) / 100;
    const lng = Math.round((-170 + Math.random() * 60) * 100) / 100;
    const geo = await world.geography(ops);
    const square = (x: number, y: number) => ({
      type: 'Polygon',
      coordinates: [
        [
          [x, y],
          [x + 0.1, y],
          [x + 0.1, y + 0.1],
          [x, y + 0.1],
          [x, y],
        ],
      ],
    });
    const area = await prisma.serviceArea.findFirstOrThrow({ where: { cityId: geo.cityId } });
    await http()
      .patch(`/api/v1/admin/geo/service-areas/${area.id}`)
      .set(ops)
      .send({ boundary: square(lng, lat) })
      .expect(200);
    const inside = `lat=${(lat + 0.05).toFixed(2)}&lng=${(lng + 0.05).toFixed(2)}`;
    const near = `lat=${(lat + 0.3).toFixed(2)}&lng=${lng.toFixed(2)}`;
    const far = `lat=${(lat + 2).toFixed(2)}&lng=${lng.toFixed(2)}`;

    expect((await set(admin, name('platform'))).status).toBe(200);
    expect(await asks(inside)).toContain('/platform/');
    await put('MARKET', geo.marketId, name('market'), 0).expect(200);
    for (const q of [inside, near, `cityId=${geo.cityId}`, `marketId=${geo.marketId}`]) {
      expect(await asks(q)).toContain('/market/');
    }
    await put('CITY', geo.cityId, name('city'), 0).expect(200);
    for (const q of [inside, near, `cityId=${geo.cityId}`]) {
      expect(await asks(q)).toContain('/city/');
    }
    // The city is not the whole market, and a place far from every city has the platform's map.
    expect(await asks(`marketId=${geo.marketId}`)).toContain('/market/');
    expect(await asks(far)).toContain('/platform/');
    expect(await asks('')).toContain('/platform/');
    // A city may have no map although its market has one.
    const off = { ...name('city'), tiles: { ...OFF, urlTemplate: null } };
    await put('CITY', geo.cityId, off, 1).expect(200);
    expect(await asks(inside)).toBeNull();
    await put('CITY', geo.cityId, null, 2).expect(200);
    expect(await asks(inside)).toContain('/market/');

    for (const bad of ['lat=12.78', 'lat=95&lng=45', 'cityId=aden']) {
      await http().get(`/api/v1/maps/tiles?${bad}`).expect(400);
    }
  });
});
