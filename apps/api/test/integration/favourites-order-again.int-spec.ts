import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE } from '../helpers/marketplace.js';

type Customer = { userId: string; auth: Auth };
type Shop = { merchantId: string; storeId: string; owner: Auth };

/** T-MOBILE-011: favourite stores, and filling the cart from a past order at today's prices. */
describe('Favourite stores and order again (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: Shop;
  let other: Shop;
  let ids: { kofta: string; salad: string; tea: string; pizza: string };
  let pizza: { small: string; large: string; olives: string };
  const http = () => world.http();

  const product = async (s: Shop, body: Record<string, unknown>) => {
    const cat = await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/categories`)
      .set(s.owner)
      .send({ name: `C ${randomUUID().slice(0, 8)}` })
      .expect(201);
    return (
      await http()
        .post(`/api/v1/merchant/stores/${s.storeId}/products`)
        .set(s.owner)
        .send({ categoryId: cat.body.data.id, ...body })
        .expect(201)
    ).body.data;
  };

  const favourites = async (c: Customer, query: object = {}) =>
    (await http().get('/api/v1/me/favourite-stores').set(c.auth).query(query).expect(200)).body
      .data as { store: { id: string; opensNext: unknown }; delivers: boolean | null }[];
  const keep = (c: Customer, storeId: string) =>
    http().put(`/api/v1/me/favourite-stores/${storeId}`).set(c.auth);

  const add = (c: Customer, body: Record<string, unknown>) =>
    http().post('/api/v1/cart/items').set(c.auth).send(body).expect(201);
  const cartOf = async (c: Customer) =>
    (await http().get('/api/v1/cart').set(c.auth).expect(200)).body.data;
  const again = (c: Customer, orderId: string, body: object = {}) =>
    http().post(`/api/v1/orders/${orderId}/order-again`).set(c.auth).send(body);

  /** Places an order for 2 large pizzas with olives, 1 kofta and 3 salads. */
  const order = async (c: Customer) => {
    const line = (productId: string, quantity: number, more = {}) =>
      add(c, { storeId: shop.storeId, productId, quantity, ...more });
    await line(ids.pizza, 2, { variantId: pizza.large, optionIds: [pizza.olives] });
    await line(ids.kofta, 1);
    await line(ids.salad, 3);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(c.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: geo.marketId,
      })
      .expect(201);
    const addressId = address.body.data.id as string;
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    const placed = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ paymentMethod: 'CASH', addressId, quoteId: quote.body.data.quoteId })
      .expect(201);
    return placed.body.data.id as string;
  };

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    const ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    other = await world.merchantWithStore(ops, geo);
    const p = await product(shop, {
      name: 'Pizza',
      priceMinor: '0',
      variants: [
        { name: 'Small', priceMinor: '100000' },
        { name: 'Large', priceMinor: '150000' },
      ],
      optionGroups: [
        {
          name: 'Extras',
          minSelect: 0,
          maxSelect: 2,
          options: [{ name: 'Olives', priceMinor: '10000' }],
        },
      ],
    });
    pizza = {
      small: p.variants[0].id,
      large: p.variants[1].id,
      olives: p.optionGroups[0].options[0].id,
    };
    ids = {
      pizza: p.id,
      kofta: (await product(shop, { name: 'Kofta', nameAr: 'كفتة', priceMinor: '120000' })).id,
      salad: (await product(shop, { name: 'Salad', priceMinor: '60000' })).id,
      tea: (await product(other, { name: 'Tea', priceMinor: '30000' })).id,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  describe('favourite stores', () => {
    it('keeps, lists newest first and removes; repeating changes nothing; others see nothing', async () => {
      const c = await world.customer();
      expect(await favourites(c)).toEqual([]);
      await keep(c, shop.storeId).expect(200);
      await keep(c, other.storeId).expect(200);
      await keep(c, shop.storeId).expect(200);
      const list = await favourites(c);
      expect(list.map((f) => f.store.id)).toEqual([other.storeId, shop.storeId]);
      // The card the store list shows, and no answer about delivery without a point.
      expect(list[1]).toMatchObject({
        delivers: null,
        store: { openNow: { open: true }, opensNext: null, rating: null },
      });

      expect(await favourites(await world.customer())).toEqual([]);

      const remove = () =>
        http().delete(`/api/v1/me/favourite-stores/${other.storeId}`).set(c.auth).expect(200);
      await remove();
      await remove();
      expect((await favourites(c)).map((f) => f.store.id)).toEqual([shop.storeId]);
    });

    it('says whether each delivers to the point, in the named market', async () => {
      const c = await world.customer();
      await keep(c, shop.storeId).expect(200);
      const delivers = async (query: object) => (await favourites(c, query))[0]!.delivers;
      expect(await delivers(CRATER)).toBe(true);
      expect(await delivers({ ...CRATER, marketId: geo.marketId })).toBe(true);
      expect(await delivers({ ...CRATER, marketId: randomUUID() })).toBe(false);
      expect(await delivers(OUTSIDE)).toBe(false);
      await http()
        .get('/api/v1/me/favourite-stores')
        .set(c.auth)
        .query({ lat: CRATER.lat })
        .expect(400);
    });

    it('hides a paused branch until it is back; a hidden or unknown one cannot be added', async () => {
      const c = await world.customer();
      await keep(c, other.storeId).expect(200);
      const status = (s: 'PAUSED' | 'ACTIVE') =>
        prisma.store.update({ where: { id: other.storeId }, data: { status: s } });
      await status('PAUSED');
      try {
        expect(await favourites(c)).toEqual([]);
        const hidden = await keep(await world.customer(), other.storeId);
        expect([hidden.status, hidden.body.error.code]).toEqual([404, 'STORE_NOT_FOUND']);
      } finally {
        await status('ACTIVE');
      }
      expect(await favourites(c)).toHaveLength(1);
      expect((await keep(c, randomUUID())).status).toBe(404);
    });

    it('holds at most 100; keeping one of them again is still fine', async () => {
      const c = await world.customer();
      const { cityId } = geo;
      const rows = Array.from({ length: 100 }, () => randomUUID());
      await prisma.store.createMany({
        data: rows.map((id) => ({
          id,
          merchantId: shop.merchantId,
          cityId,
          name: 'Kept',
          kind: 'RESTAURANT',
          addressText: 'Crater',
          latitude: CRATER.lat,
          longitude: CRATER.lng,
          status: 'PAUSED' as const,
          deliveryMode: 'PLATFORM_ONLY' as const,
          inventoryMode: 'AVAILABILITY_ONLY' as const,
          prepTimeMinutes: 15,
        })),
      });
      await prisma.favouriteStore.createMany({
        data: rows.map((storeId) => ({ userId: c.userId, storeId })),
      });
      const full = await keep(c, shop.storeId);
      expect([full.status, full.body.error.code]).toEqual([422, 'FAVOURITES_FULL']);
      await http().delete(`/api/v1/me/favourite-stores/${rows[0]}`).set(c.auth).expect(200);
      await keep(c, shop.storeId).expect(200);
      await keep(c, shop.storeId).expect(200);
    });

    it('is for signed-in customers only', async () => {
      await http().get('/api/v1/me/favourite-stores').expect(401);
      await http().get('/api/v1/me/favourite-stores').set(shop.owner).expect(403);
    });
  });

  describe('order again', () => {
    it("fills the cart with the order's lines and choices at today's prices", async () => {
      const c = await world.customer();
      const orderId = await order(c);
      expect((await cartOf(c)).items).toEqual([]);
      await prisma.product.update({ where: { id: ids.kofta }, data: { priceMinor: 130000n } });
      try {
        const res = await again(c, orderId).expect(200);
        expect(res.body.data.skipped).toEqual([]);
        expect(res.body.data.cart).toMatchObject({
          storeId: shop.storeId,
          items: [
            {
              productId: ids.pizza,
              variantId: pizza.large,
              optionIds: [pizza.olives],
              quantity: 2,
              unitPriceMinor: '150000',
              available: true,
            },
            { productId: ids.kofta, quantity: 1, unitPriceMinor: '130000' },
            { productId: ids.salad, quantity: 3, unitPriceMinor: '60000' },
          ],
        });
        expect(await cartOf(c)).toEqual(res.body.data.cart);
        // The past order keeps its own prices, and nothing was ordered.
        const past = await http().get(`/api/v1/orders/${orderId}`).set(c.auth).expect(200);
        expect(past.body.data.items[1].unitPriceMinor).toBe('120000');
        expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(1);
      } finally {
        await prisma.product.update({ where: { id: ids.kofta }, data: { priceMinor: 120000n } });
      }
    });

    it('leaves out and names what is sold out, changed or needs a prescription', async () => {
      const c = await world.customer();
      const orderId = await order(c);
      const [kofta, salad] = [{ id: ids.kofta }, { id: ids.salad }];
      await prisma.product.update({ where: kofta, data: { isAvailable: false } });
      await prisma.productVariant.update({
        where: { id: pizza.large },
        data: { isActive: false },
      });
      try {
        const res = await again(c, orderId).expect(200);
        expect(res.body.data.skipped).toEqual([
          {
            productName: 'Pizza',
            productNameAr: null,
            variantName: 'Large',
            quantity: 2,
            reason: 'INVALID_SELECTION',
          },
          {
            productName: 'Kofta',
            productNameAr: 'كفتة',
            variantName: null,
            quantity: 1,
            reason: 'ITEM_UNAVAILABLE',
          },
        ]);
        expect(res.body.data.cart.items).toHaveLength(1);

        // Nothing left: refused, and the cart stays as it was, even with consent.
        await prisma.product.update({ where: salad, data: { requiresPrescription: true } });
        const before = await prisma.cartItem.findMany({
          where: { cart: { customerId: c.userId } },
        });
        const none = await again(c, orderId, { replaceCart: true });
        expect([none.status, none.body.error.code]).toEqual([422, 'ORDER_AGAIN_UNAVAILABLE']);
        expect(
          await prisma.cartItem.findMany({ where: { cart: { customerId: c.userId } } }),
        ).toEqual(before);
      } finally {
        await prisma.product.update({ where: kofta, data: { isAvailable: true } });
        await prisma.product.update({ where: salad, data: { requiresPrescription: false } });
        await prisma.productVariant.update({
          where: { id: pizza.large },
          data: { isActive: true },
        });
      }
    });

    it('empties a cart only with consent; repeated and simultaneous requests never double it', async () => {
      const c = await world.customer();
      const orderId = await order(c);
      await add(c, { storeId: other.storeId, productId: ids.tea, quantity: 1 });
      const refused = await again(c, orderId);
      expect([refused.status, refused.body.error.code]).toEqual([409, 'CART_NOT_EMPTY']);
      expect(await cartOf(c)).toMatchObject({
        storeId: other.storeId,
        items: [{ productId: ids.tea }],
      });

      await again(c, orderId, { replaceCart: true }).expect(200);
      const all = await Promise.all(
        [1, 2, 3, 4].map(() => again(c, orderId, { replaceCart: true })),
      );
      expect(all.map((r) => r.status)).toEqual([200, 200, 200, 200]);
      const cart = await cartOf(c);
      expect(cart.storeId).toBe(shop.storeId);
      expect(cart.items.map((i: { quantity: number }) => i.quantity)).toEqual([2, 1, 3]);

      // An empty cart, two at once: one fills it, the other is asked.
      await http().delete('/api/v1/cart').set(c.auth).expect(200);
      const two = await Promise.all([again(c, orderId), again(c, orderId)]);
      expect(two.map((r) => r.status).sort()).toEqual([200, 409]);
      expect((await cartOf(c)).items).toHaveLength(3);
    });

    it("refuses another customer's order and a store that is gone", async () => {
      const c = await world.customer();
      const orderId = await order(c);
      const intruder = await again(await world.customer(), orderId);
      expect([intruder.status, intruder.body.error.code]).toEqual([404, 'ORDER_NOT_FOUND']);
      await http().post(`/api/v1/orders/${orderId}/order-again`).send({}).expect(401);
      await prisma.store.update({ where: { id: shop.storeId }, data: { status: 'PAUSED' } });
      try {
        const gone = await again(c, orderId);
        expect([gone.status, gone.body.error.code]).toEqual([404, 'STORE_NOT_FOUND']);
      } finally {
        await prisma.store.update({ where: { id: shop.storeId }, data: { status: 'ACTIVE' } });
      }
    });
  });
});
