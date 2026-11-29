import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

/**
 * DC-003 market isolation through the real API and PostGIS: a point resolves to the active
 * markets whose areas cover it; browsing never mixes markets and asks when they overlap; checkout
 * only works for a branch whose own city covers the address, and the order keeps that market.
 * The test uses its own region (far from the Crater box every other suite shares).
 */
describe('Market isolation (real API + PostGIS)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  const http = () => world.http();

  // A private region: west box, east box, overlapping in the middle.
  const WEST = { minLng: 44.0, minLat: 14.0, maxLng: 44.06, maxLat: 14.04 };
  const EAST = { minLng: 44.04, minLat: 14.0, maxLng: 44.1, maxLat: 14.04 };
  const ONLY_WEST = { lat: 14.02, lng: 44.01 };
  const BOTH = { lat: 14.02, lng: 44.05 };
  const ONLY_EAST = { lat: 14.02, lng: 44.09 };
  const box = (b: typeof WEST) => ({
    type: 'Polygon',
    coordinates: [
      [
        [b.minLng, b.minLat],
        [b.maxLng, b.minLat],
        [b.maxLng, b.maxLat],
        [b.minLng, b.maxLat],
        [b.minLng, b.minLat],
      ],
    ],
  });

  /** An active market with one active city whose single area is `b`, and a priced branch. */
  async function region(b: typeof WEST) {
    const geo = await world.geography(ops);
    // Replace the shared Crater box with this region's box (keeps other suites unaffected).
    await http()
      .patch(`/api/v1/admin/geo/service-areas/${geo.areaId}`)
      .set(ops)
      .send({ boundary: box(b) })
      .expect(200);
    for (const [path, body] of [
      ['delivery-fee-rules', { deliveryFeeMinor: '50000' }],
      ['commission-rules', { strategy: 'PERCENTAGE', rateBps: 1000 }],
    ] as const) {
      await http()
        .post(`/api/v1/admin/pricing/${path}`)
        .set(finance)
        .send({ scope: 'MARKET', scopeId: geo.marketId, fixture: true, ...body })
        .expect(201);
    }
    await world.marketCashLimit(finance, geo.marketId);
    const shop = await world.merchantWithStore(ops, geo);
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: cat.body.data.id, name: 'Kofta', priceMinor: '120000' })
      .expect(201);
    return { geo, shop, productId: product.body.data.id as string };
  }

  let west: Awaited<ReturnType<typeof region>>;
  let east: Awaited<ReturnType<typeof region>>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    // Earlier runs leave regions here too: deactivate their areas so this run starts clean.
    await prisma.$executeRaw`
      UPDATE service_areas SET status = 'INACTIVE'
       WHERE status = 'ACTIVE'
         AND extensions.ST_Intersects(boundary,
               extensions.ST_MakeEnvelope(43.99, 13.99, 44.11, 14.05, 4326)::extensions.geography)`;
    west = await region(WEST);
    east = await region(EAST);
  });

  afterAll(async () => {
    await app.close();
  });

  const coverage = async (p: { lat: number; lng: number }) =>
    (await http().get(`/api/v1/coverage?lat=${p.lat}&lng=${p.lng}`).expect(200)).body.data;
  const browse = (p: { lat: number; lng: number }, marketId?: string) =>
    http().get(
      `/api/v1/stores?lat=${p.lat}&lng=${p.lng}${marketId ? `&marketId=${marketId}` : ''}`,
    );
  const ids = (res: { body: { data: { id: string }[] } }) => res.body.data.map((s) => s.id);

  it('resolves each point to the markets that serve it', async () => {
    expect(await coverage(ONLY_WEST)).toMatchObject({
      covered: true,
      ambiguous: false,
      markets: [{ marketId: west.geo.marketId, currencyCode: 'YER' }],
    });
    const both = await coverage(BOTH);
    expect(both.ambiguous).toBe(true);
    expect(both.markets.map((m: { marketId: string }) => m.marketId).sort()).toEqual(
      [west.geo.marketId, east.geo.marketId].sort(),
    );
    expect(await coverage({ lat: 14.5, lng: 44.5 })).toEqual({
      covered: false,
      ambiguous: false,
      markets: [],
    });
  });

  it('browsing never mixes markets; where they overlap the customer must choose', async () => {
    expect(ids(await browse(ONLY_WEST).expect(200))).toEqual([west.shop.storeId]);
    expect(ids(await browse(ONLY_EAST).expect(200))).toEqual([east.shop.storeId]);
    const ambiguous = await browse(BOTH);
    expect([ambiguous.status, ambiguous.body.error.code]).toEqual([409, 'MARKET_AMBIGUOUS']);
    expect(ambiguous.body.error.details).toHaveLength(2);
    expect(ids(await browse(BOTH, east.geo.marketId).expect(200))).toEqual([east.shop.storeId]);
    // A market that does not deliver to the point shows nothing (never another market's stores).
    expect(ids(await browse(ONLY_WEST, east.geo.marketId).expect(200))).toEqual([]);
  });

  it('branches that cannot deliver (merchant-courier modes) are not listed', async () => {
    const storeOnly = await world.merchantWithStore(ops, west.geo);
    expect(ids(await browse(ONLY_WEST).expect(200)).sort()).toEqual(
      [west.shop.storeId, storeOnly.storeId].sort(),
    );
    await http()
      .patch(`/api/v1/admin/stores/${storeOnly.storeId}/admin-settings`)
      .set(ops)
      .send({ deliveryMode: 'STORE_ONLY' })
      .expect(200);
    expect(ids(await browse(ONLY_WEST).expect(200))).toEqual([west.shop.storeId]);
  });

  it('an inactive market is invisible: no coverage, no branches, no checkout', async () => {
    await http()
      .patch(`/api/v1/admin/geo/markets/${east.geo.marketId}`)
      .set(await world.superAdmin())
      .send({ reason: 'test step', status: 'INACTIVE' })
      .expect(200);
    try {
      expect((await coverage(BOTH)).ambiguous).toBe(false);
      expect(ids(await browse(BOTH).expect(200))).toEqual([west.shop.storeId]);
      expect(ids(await browse(ONLY_EAST).expect(200))).toEqual([]);
      await http().get(`/api/v1/stores/${east.shop.storeId}`).expect(404);
    } finally {
      await http()
        .patch(`/api/v1/admin/geo/markets/${east.geo.marketId}`)
        .set(await world.superAdmin())
        .send({ reason: 'test step', status: 'ACTIVE' })
        .expect(200);
    }
  });

  it('checkout needs the branch’s own coverage; the order keeps the branch’s market', async () => {
    const c = await world.customer();
    const quoteAt = async (shop: { storeId: string }, productId: string, location: object) => {
      await http().delete('/api/v1/cart').set(c.auth);
      await http()
        .post('/api/v1/cart/items')
        .set(c.auth)
        .send({ storeId: shop.storeId, productId, quantity: 1 })
        .expect(201);
      const addressId = (
        await http()
          .post('/api/v1/me/addresses')
          .set(c.auth)
          .send({
            label: `A ${randomUUID().slice(0, 6)}`,
            details: 'Near the old market',
            location,
          })
          .expect(201)
      ).body.data.id as string;
      const quote = await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId, paymentMethod: 'CASH' });
      return { quote, addressId };
    };
    // An address only the east market serves cannot be quoted by a west branch.
    const outside = await quoteAt(west.shop, west.productId, ONLY_EAST);
    expect([outside.quote.status, outside.quote.body.error.code]).toEqual([
      422,
      'OUTSIDE_SERVICE_AREA',
    ]);
    // In the overlap, choosing the east branch fixes the east market for quote and order.
    const overlap = await quoteAt(east.shop, east.productId, BOTH);
    expect(overlap.quote.status).toBe(201);
    const order = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({
        quoteId: overlap.quote.body.data.quoteId,
        addressId: overlap.addressId,
        paymentMethod: 'CASH',
      })
      .expect(201);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.body.data.id } });
    const area = await prisma.serviceArea.findUniqueOrThrow({ where: { id: row.serviceAreaId! } });
    expect([row.marketId, area.cityId]).toEqual([east.geo.marketId, east.geo.cityId]);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: row.id } });
    expect(payment.marketId).toBe(east.geo.marketId);
  });

  it('admins see when an area overlaps another market', async () => {
    const areas = await http()
      .get(`/api/v1/admin/geo/cities/${west.geo.cityId}/service-areas`)
      .set(ops)
      .expect(200);
    const westArea = areas.body.data.find((a: { id: string }) => a.id === west.geo.areaId);
    expect(westArea.crossMarketOverlaps).toEqual([
      expect.objectContaining({ areaId: east.geo.areaId }),
    ]);
  });
});
