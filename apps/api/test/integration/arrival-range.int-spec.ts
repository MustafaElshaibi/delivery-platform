import type { INestApplication } from '@nestjs/common';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** D-175: the arrival time a customer is shown, and that it stays as it was shown. */
describe('Arrival range (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const http = () => world.http();
  const POLICY = { enabled: true, minutesPerKm: 4, handoverMinutes: 8, rangeMinutes: 10 };
  /** About 1.1 km north of the branch: 5 minutes of way at 4 minutes a km. */
  const north = { lat: CRATER.lat + 0.01, lng: CRATER.lng };

  const data = async (auth: Auth, path: string) =>
    (await http().get(`/api/v1${path}`).set(auth).expect(200)).body.data;
  const card = async (storeId: string, at: { lat: number; lng: number }, marketId: string) =>
    (
      await http()
        .get(`/api/v1/stores?lat=${at.lat}&lng=${at.lng}&marketId=${marketId}&limit=50`)
        .expect(200)
    ).body.data.find((s: { id: string }) => s.id === storeId);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('is the same on the list, the store page, the quote and the order', async () => {
    const { shop, geo, productId } = await orders.pricedShop(ops);
    await prisma.store.update({ where: { id: shop.storeId }, data: { prepTimeMinutes: 15 } });
    // 15 preparation + 8 handover + 0 or 5 on the way.
    expect((await card(shop.storeId, CRATER, geo.marketId)).arrival).toEqual({
      fromMinutes: 20,
      toMinutes: 30,
    });
    const range = { fromMinutes: 25, toMinutes: 35 };
    expect((await card(shop.storeId, north, geo.marketId)).arrival).toEqual(range);
    const page = (query: string) => http().get(`/api/v1/stores/${shop.storeId}${query}`);
    const at = await page(`?lat=${north.lat}&lng=${north.lng}`).expect(200);
    expect(at.body.data.arrival).toEqual(range);
    expect((await page('').expect(200)).body.data).not.toHaveProperty('arrival');
    await page(`?lat=${north.lat}`).expect(400);

    const t = await orders.placeOrder(shop, productId, { location: north });
    const quote = await prisma.priceQuote.findFirstOrThrow({
      where: { order: { id: t.orderId } },
    });
    const read = await data(t.customer.auth, `/checkout/quotes/${quote.id}`);
    expect(read.arrival).toEqual(range);
    const waiting = { ...range, earliest: null, latest: null, isLate: false };
    expect((await data(t.customer.auth, `/orders/${t.orderId}`)).arrival).toEqual(waiting);
    expect((await data(shop.owner, `/merchant/orders/${t.orderId}`)).arrival).toEqual(waiting);
  });

  it('counts from the acceptance and never moves, and ends with the order', async () => {
    const { shop, geo, productId } = await orders.pricedShop(ops);
    const t = await orders.placeOrder(shop, productId);
    const before = (await data(t.customer.auth, `/orders/${t.orderId}`)).arrival;
    // Later changes of the branch and of the policy do not touch it.
    await prisma.store.update({ where: { id: shop.storeId }, data: { prepTimeMinutes: 90 } });
    await orders.setPolicy(ops, 'order.arrival', 'MARKET', geo.marketId, {
      ...POLICY,
      minutesPerKm: 30,
      rangeMinutes: 60,
    });
    await orders.merchant(shop.owner, t.orderId, 'accept').expect(200);
    const accepted = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: t.orderId, toStatus: 'ACCEPTED' },
    });
    const after = (minutes: number) =>
      new Date(accepted.createdAt.getTime() + minutes * 60_000).toISOString();
    const expected = {
      ...before,
      earliest: after(before.fromMinutes),
      latest: after(before.toMinutes),
      isLate: false,
    };
    const list = async (auth: Auth, path: string) => {
      const found = await data(auth, path);
      return (found.items ?? found).find((o: { id: string }) => o.id === t.orderId).arrival;
    };
    expect((await data(t.customer.auth, `/orders/${t.orderId}`)).arrival).toEqual(expected);
    expect(await list(t.customer.auth, '/orders')).toEqual(expected);
    expect(await list(shop.owner, `/merchant/orders?storeId=${shop.storeId}`)).toEqual(expected);
    expect((await data(shop.owner, `/merchant/orders/${t.orderId}`)).arrival).toEqual(expected);
    expect(await list(ops, `/admin/orders?storeId=${shop.storeId}`)).toEqual(expected);

    await expect(
      prisma.order.update({ where: { id: t.orderId }, data: { arrivalToMinutes: 999 } }),
    ).rejects.toThrow(/immutable/);

    const refused = await orders.placeOrder(shop, productId);
    await orders
      .merchant(shop.owner, refused.orderId, 'reject', { reasonCode: 'TOO_BUSY' })
      .expect(200);
    expect((await data(refused.customer.auth, `/orders/${refused.orderId}`)).arrival).toBeNull();
    expect((await card(shop.storeId, CRATER, geo.marketId)).arrival.toMinutes).toBeGreaterThan(90);
  });

  it('is not shown where staff switched it off', async () => {
    const { shop, geo, productId } = await orders.pricedShop(ops);
    await orders.setPolicy(ops, 'order.arrival', 'MARKET', geo.marketId, {
      ...POLICY,
      enabled: false,
    });
    expect((await card(shop.storeId, CRATER, geo.marketId)).arrival).toBeNull();
    const t = await orders.placeOrder(shop, productId);
    expect((await data(t.customer.auth, `/orders/${t.orderId}`)).arrival).toBeNull();
  });

  it('measures from the rounded point of a branch whose address is hidden', async () => {
    const { shop, geo } = await orders.pricedShop(ops);
    await orders.setPolicy(ops, 'order.arrival', 'MARKET', geo.marketId, {
      ...POLICY,
      minutesPerKm: 30,
    });
    const store = await prisma.store.findUniqueOrThrow({ where: { id: shop.storeId } });
    const asked = { lat: store.latitude, lng: store.longitude };
    const exact = (await card(shop.storeId, asked, geo.marketId)).arrival;
    const type = await prisma.storeType.findUniqueOrThrow({ where: { code: store.kind } });
    await prisma.storeType.update({ where: { id: type.id }, data: { hidesAddress: true } });
    try {
      const shown = (await card(shop.storeId, asked, geo.marketId)).arrival;
      expect(shown.fromMinutes).toBeGreaterThan(exact.fromMinutes);
    } finally {
      await prisma.storeType.update({
        where: { id: type.id },
        data: { hidesAddress: type.hidesAddress },
      });
    }
  });
});
