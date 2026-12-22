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

  it('offers languages per market, with the default among them', async () => {
    const url = `/api/v1/admin/geo/markets/${west.geo.marketId}`;
    const patch = (body: object) => http().patch(url).set(ops).send(body);
    expect((await coverage(ONLY_WEST)).markets[0]).toMatchObject({
      languages: ['ar', 'en'],
      defaultLanguage: 'ar',
    });
    const refused = await patch({ languages: ['en'] }).expect(422);
    expect(refused.body.error.code).toBe('DEFAULT_LANGUAGE_NOT_OFFERED');
    await patch({ languages: ['fr'] }).expect(400);
    await patch({ languages: [] }).expect(400);
    await patch({ languages: ['en'], defaultLanguage: 'en' }).expect(200);
    expect((await coverage(ONLY_WEST)).markets[0]).toMatchObject({
      languages: ['en'],
      defaultLanguage: 'en',
    });
    for (const data of [
      { languages: [] },
      { languages: ['ar', 'ar'] },
      { defaultLanguage: 'ar' },
    ]) {
      await expect(
        prisma.market.update({ where: { id: west.geo.marketId }, data }),
      ).rejects.toThrow();
    }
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

  it('a STORE_ONLY branch without a courier of its merchant is not listed (D-014)', async () => {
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

  const saveAddress = (c: { auth: Auth }, location: object, marketId?: string) =>
    http().post('/api/v1/me/addresses').set(c.auth).send({
      label: 'Home',
      region: 'Aden',
      city: 'Aden',
      district: 'Crater',
      details: 'Near the old market',
      location,
      marketId,
    });
  const addToCart = async (
    c: { auth: Auth },
    r: Awaited<ReturnType<typeof region>>,
  ): Promise<void> => {
    await http().delete('/api/v1/cart').set(c.auth);
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: r.shop.storeId, productId: r.productId, quantity: 1 })
      .expect(201);
  };
  const quoteFor = (c: { auth: Auth }, addressId: string) =>
    http().post('/api/v1/checkout/quote').set(c.auth).send({ addressId, paymentMethod: 'CASH' });
  const orderFor = (c: { auth: Auth }, quoteId: string, addressId: string) =>
    http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ quoteId, addressId, paymentMethod: 'CASH' });
  const outcome = (res: { status: number; body: { error?: { code: string } } }) => [
    res.status,
    res.body.error?.code,
  ];

  it('takes the country, and so the required fields, from the bound market', async () => {
    const c = await world.customer();
    const bare = { label: 'Home', details: 'Near the old market', location: ONLY_WEST };
    const post = (b: object) => http().post('/api/v1/me/addresses').set(c.auth).send(b);
    expect(outcome(await post(bare))).toEqual([422, 'ADDRESS_FIELDS_REQUIRED']);
    expect(outcome(await post({ ...bare, countryCode: 'SA' }))).toEqual([
      422,
      'ADDRESS_COUNTRY_MISMATCH',
    ]);
  });

  it('an address is bound to its market; an ambiguous pin needs an explicit choice', async () => {
    const c = await world.customer();
    const single = await saveAddress(c, ONLY_WEST).expect(201);
    expect(single.body.data.marketId).toBe(west.geo.marketId);

    const ambiguous = await saveAddress(c, BOTH);
    expect(outcome(ambiguous)).toEqual([409, 'MARKET_AMBIGUOUS']);
    expect(ambiguous.body.error.details).toHaveLength(2);
    const chosen = await saveAddress(c, BOTH, east.geo.marketId).expect(201);
    expect(chosen.body.data.marketId).toBe(east.geo.marketId);
    expect(outcome(await saveAddress(c, ONLY_WEST, east.geo.marketId))).toEqual([
      422,
      'MARKET_NOT_SERVING_LOCATION',
    ]);
    expect((await saveAddress(c, { lat: 14.5, lng: 44.5 }).expect(201)).body.data.marketId).toBe(
      null,
    );

    // Editing text keeps the binding; moving the pin resolves it again.
    const url = `/api/v1/me/addresses/${chosen.body.data.id}`;
    const patch = (body: object) => http().patch(url).set(c.auth).send(body);
    expect((await patch({ label: 'Work' }).expect(200)).body.data.marketId).toBe(east.geo.marketId);
    expect((await patch({ location: ONLY_WEST }).expect(200)).body.data.marketId).toBe(
      west.geo.marketId,
    );
    expect(outcome(await patch({ location: BOTH }))).toEqual([409, 'MARKET_AMBIGUOUS']);
  });

  it('a branch never overrides the market of the address, at quote or at order', async () => {
    const c = await world.customer();
    // The east branch covers this point, but the customer's address is bound to the west market.
    const addressId = (await saveAddress(c, BOTH, west.geo.marketId).expect(201)).body.data
      .id as string;
    await addToCart(c, east);
    expect(outcome(await quoteFor(c, addressId))).toEqual([422, 'ADDRESS_MARKET_MISMATCH']);

    // Quote in the east market, then rebind to the west market before ordering.
    const url = `/api/v1/me/addresses/${addressId}`;
    await http().patch(url).set(c.auth).send({ marketId: east.geo.marketId }).expect(200);
    const quote = await quoteFor(c, addressId).expect(201);
    await http().patch(url).set(c.auth).send({ marketId: west.geo.marketId }).expect(200);
    expect(outcome(await orderFor(c, quote.body.data.quoteId, addressId))).toEqual([
      422,
      'ADDRESS_MARKET_MISMATCH',
    ]);

    await http().patch(url).set(c.auth).send({ marketId: east.geo.marketId }).expect(200);
    const order = await orderFor(c, quote.body.data.quoteId, addressId).expect(201);
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.body.data.id } });
    const area = await prisma.serviceArea.findUniqueOrThrow({ where: { id: row.serviceAreaId! } });
    expect([row.marketId, area.cityId]).toEqual([east.geo.marketId, east.geo.cityId]);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: row.id } });
    expect(payment.marketId).toBe(east.geo.marketId);
  });

  it('checkout revalidates the binding and resolves an unbound address without guessing', async () => {
    const c = await world.customer();
    const addressId = (await saveAddress(c, ONLY_WEST).expect(201)).body.data.id as string;
    await addToCart(c, west);
    // Rows from before the binding have no market.
    await prisma.address.update({ where: { id: addressId }, data: { marketId: null } });
    await quoteFor(c, addressId).expect(201);

    await prisma.address.update({
      where: { id: addressId },
      data: { latitude: BOTH.lat, longitude: BOTH.lng },
    });
    expect(outcome(await quoteFor(c, addressId))).toEqual([409, 'MARKET_AMBIGUOUS']);

    // A binding that no longer serves the pin.
    await prisma.address.update({
      where: { id: addressId },
      data: { marketId: east.geo.marketId, latitude: ONLY_WEST.lat, longitude: ONLY_WEST.lng },
    });
    expect(outcome(await quoteFor(c, addressId))).toEqual([422, 'ADDRESS_MARKET_UNAVAILABLE']);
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
