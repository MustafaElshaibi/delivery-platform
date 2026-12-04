import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

/** Inside the helper's big area but outside the small "core" area (about 7 km from Crater). */
const FAR = { lat: 12.83, lng: 45.08 };

const box = (minLng: number, minLat: number, maxLng: number, maxLat: number) => ({
  type: 'Polygon',
  coordinates: [
    [
      [minLng, minLat],
      [maxLng, minLat],
      [maxLng, maxLat],
      [minLng, maxLat],
      [minLng, minLat],
    ],
  ],
});

/**
 * Branch delivery coverage (T-GEO-008, DC-003) on the real API and PostGIS: coverage is
 * explicit, and browse and quotes apply the same branch rules.
 */
describe('Branch delivery coverage (real API + PostgreSQL/PostGIS)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let coreAreaId: string;
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let customer: Awaited<ReturnType<ReturnType<typeof marketplace>['customer']>>;
  const http = () => world.http();

  const setCoverage = (storeId: string, body: object, auth: Auth = ops) =>
    http()
      .put(`/api/v1/admin/stores/${storeId}/coverage`)
      .set(auth)
      .send({ reason: 'coverage test', ...body });

  const browse = async (point: { lat: number; lng: number }) =>
    (
      await http()
        .get(`/api/v1/stores?lat=${point.lat}&lng=${point.lng}&marketId=${geo.marketId}`)
        .expect(200)
    ).body.data.map((s: { id: string }) => s.id) as string[];

  /** A quote for the customer's cart delivered to `point` (status and body). */
  async function quoteAt(point: { lat: number; lng: number }) {
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(customer.auth)
      .send({
        label: `A${Math.random()}`.slice(0, 20),
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Blue door, near the market',
        location: point,
        marketId: geo.marketId,
      })
      .expect(201);
    return http()
      .post('/api/v1/checkout/quote')
      .set(customer.auth)
      .send({ addressId: address.body.data.id, paymentMethod: 'CASH' });
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    // A small area around Crater, inside the helper's larger one (same market: overlap allowed).
    const core = await http()
      .post(`/api/v1/admin/geo/cities/${geo.cityId}/service-areas`)
      .set(ops)
      .send({
        name: `Core ${Date.now()}`,
        status: 'ACTIVE',
        boundary: box(45.03, 12.775, 45.045, 12.785),
      })
      .expect(201);
    coreAreaId = core.body.data.id as string;
    shop = await world.merchantWithStore(ops, geo); // city-wide, at Crater
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: cat.body.data.id, name: 'Saltah', priceMinor: '150000' })
      .expect(201);
    customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: shop.storeId, productId: product.body.data.id, quantity: 1 })
      .expect(201);
  });

  afterAll(async () => {
    await app.close();
  });

  it('a new branch serves nobody and cannot be opened until Operations set its coverage', async () => {
    const created = await http()
      .post(`/api/v1/admin/merchants/${shop.merchantId}/stores`)
      .set(ops)
      .send({
        name: `New ${Date.now()}`,
        kind: 'RESTAURANT',
        cityId: geo.cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    const storeId = created.body.data.id as string;
    const view = await http().get(`/api/v1/admin/stores/${storeId}/coverage`).set(ops).expect(200);
    expect(view.body.data).toMatchObject({
      mode: 'SELECTED_AREAS',
      areas: [],
      servesAnyone: false,
    });

    const refused = await http()
      .post(`/api/v1/merchant/stores/${storeId}/status`)
      .set(shop.owner)
      .send({ status: 'ACTIVE' })
      .expect(422);
    expect(refused.body.error.code).toBe('COVERAGE_MISSING');

    await setCoverage(storeId, { mode: 'SELECTED_AREAS', includedAreaIds: [coreAreaId] }).expect(
      200,
    );
    await http()
      .post(`/api/v1/merchant/stores/${storeId}/status`)
      .set(shop.owner)
      .send({ status: 'ACTIVE' })
      .expect(200);
  });

  it('city-wide: served everywhere in the city, through the most specific area', async () => {
    expect(await browse(CRATER)).toContain(shop.storeId);
    expect(await browse(FAR)).toContain(shop.storeId);
    const q = await quoteAt(CRATER);
    expect(q.status).toBe(201);
    const row = await prisma.priceQuote.findUniqueOrThrow({ where: { id: q.body.data.quoteId } });
    expect(row.serviceAreaId).toBe(coreAreaId); // the small area, as before T-GEO-008
  });

  it('selected areas: only the chosen area is served, in browse and in quotes', async () => {
    const set = await setCoverage(shop.storeId, {
      mode: 'SELECTED_AREAS',
      includedAreaIds: [coreAreaId],
    }).expect(200);
    expect(set.body.data).toMatchObject({
      mode: 'SELECTED_AREAS',
      includedAreaIds: [coreAreaId],
      servesAnyone: true,
      areas: [expect.objectContaining({ id: coreAreaId, kind: 'INCLUDE', active: true })],
    });
    expect(await browse(CRATER)).toContain(shop.storeId);
    expect(await browse(FAR)).not.toContain(shop.storeId);
    expect((await quoteAt(CRATER)).status).toBe(201);
    const far = await quoteAt(FAR);
    expect(far.status).toBe(422);
    expect(far.body.error.code).toBe('OUTSIDE_SERVICE_AREA');
  });

  it('city-wide with an exclusion: the excluded area falls back to the larger one; both excluded refuses', async () => {
    await setCoverage(shop.storeId, { mode: 'CITY_WIDE', excludedAreaIds: [coreAreaId] }).expect(
      200,
    );
    const q = await quoteAt(CRATER);
    expect(q.status).toBe(201);
    const row = await prisma.priceQuote.findUniqueOrThrow({ where: { id: q.body.data.quoteId } });
    expect(row.serviceAreaId).toBe(geo.areaId);

    await setCoverage(shop.storeId, {
      mode: 'CITY_WIDE',
      excludedAreaIds: [coreAreaId, geo.areaId],
    }).expect(200);
    expect(await browse(CRATER)).not.toContain(shop.storeId);
    expect((await quoteAt(CRATER)).body.error.code).toBe('OUTSIDE_SERVICE_AREA');
  });

  it('a maximum distance limits a city-wide branch', async () => {
    await setCoverage(shop.storeId, { mode: 'CITY_WIDE', maxDistanceMeters: 2000 }).expect(200);
    expect(await browse(CRATER)).toContain(shop.storeId);
    expect(await browse(FAR)).not.toContain(shop.storeId); // about 7 km away
    expect((await quoteAt(FAR)).body.error.code).toBe('OUTSIDE_SERVICE_AREA');
    await setCoverage(shop.storeId, { mode: 'CITY_WIDE', maxDistanceMeters: null }).expect(200);
    expect(await browse(FAR)).toContain(shop.storeId);
  });

  it('refuses areas of another city and malformed settings, and audits each change with its reason', async () => {
    const otherGeo = await world.geography(ops);
    const outside = await setCoverage(shop.storeId, {
      mode: 'SELECTED_AREAS',
      includedAreaIds: [otherGeo.areaId],
    }).expect(422);
    expect(outside.body.error.code).toBe('COVERAGE_AREA_OUTSIDE_CITY');
    const mixed = await setCoverage(shop.storeId, {
      mode: 'CITY_WIDE',
      includedAreaIds: [coreAreaId],
    }).expect(400);
    expect(mixed.body.error.code).toBe('COVERAGE_INVALID');
    await setCoverage(shop.storeId, { mode: 'CITY_WIDE', maxDistanceMeters: 50 }).expect(400);
    await http()
      .put(`/api/v1/admin/stores/${shop.storeId}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE' })
      .expect(400); // no reason

    // The database refuses an area of another city even without the service.
    await expect(
      prisma.storeCoverageArea.create({
        data: { storeId: shop.storeId, serviceAreaId: otherGeo.areaId, kind: 'EXCLUDE' },
      }),
    ).rejects.toThrow(/branch's city/);

    const audit = await prisma.auditLog.findFirst({
      where: { action: 'merchant.store_coverage_changed', resourceId: shop.storeId },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit?.metadata).toMatchObject({
      reason: 'coverage test',
      after: { mode: 'CITY_WIDE' },
    });
  });

  it('merchants see their coverage but cannot change it', async () => {
    const own = await http()
      .get(`/api/v1/merchant/stores/${shop.storeId}/coverage`)
      .set(shop.owner)
      .expect(200);
    expect(own.body.data.mode).toBe('CITY_WIDE');
    await setCoverage(shop.storeId, { mode: 'CITY_WIDE' }, shop.owner).expect(403);
    const other = await world.merchantWithStore(ops, geo);
    await http()
      .get(`/api/v1/merchant/stores/${shop.storeId}/coverage`)
      .set(other.owner)
      .expect(404);
  });
});
