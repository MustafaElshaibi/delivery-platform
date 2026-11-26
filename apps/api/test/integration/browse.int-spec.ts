import type { INestApplication } from '@nestjs/common';
import { CatalogQueries } from '../../src/modules/catalog/catalog.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE } from '../helpers/marketplace.js';

/** T-CATALOG-004: customer browse and the catalog's line-pricing contract. */
describe('Public browse and line pricing (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  type Key =
    | 'shawarma'
    | 'regular'
    | 'large'
    | 'cheese'
    | 'garlic'
    | 'pickles'
    | 'saj'
    | 'samoon'
    | 'tea'
    | 'soldOut'
    | 'secret';
  let ids: Record<Key, string>;
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const hidden = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Hidden' })
      .expect(201);
    const product = (body: Record<string, unknown>) =>
      http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
        .set(shop.owner)
        .send({ categoryId: cat.body.data.id, ...body })
        .expect(201);
    const shawarma = await product({
      name: 'Shawarma',
      priceMinor: '150000',
      variants: [
        { name: 'Regular', priceMinor: '150000' },
        { name: 'Large', priceMinor: '200000' },
      ],
      optionGroups: [
        {
          name: 'Extras',
          minSelect: 0,
          maxSelect: 2,
          options: [
            { name: 'Cheese', priceMinor: '20000' },
            { name: 'Garlic', priceMinor: '5000' },
            { name: 'Pickles' },
          ],
        },
        {
          name: 'Bread',
          minSelect: 1,
          maxSelect: 1,
          options: [{ name: 'Saj' }, { name: 'Samoon' }],
        },
      ],
    });
    const tea = await product({ name: 'Tea', priceMinor: '30000' });
    const soldOut = await product({ name: 'Mandi', priceMinor: '500000' });
    await http()
      .put(`/api/v1/merchant/stores/${shop.storeId}/products/${soldOut.body.data.id}/availability`)
      .set(shop.owner)
      .send({ available: false })
      .expect(200);
    const hiddenProduct = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: hidden.body.data.id, name: 'Secret', priceMinor: '1000' })
      .expect(201);
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/categories/${hidden.body.data.id}`)
      .set(shop.owner)
      .send({ isActive: false })
      .expect(200);
    const s = shawarma.body.data;
    const option = (group: number, i: number) => s.optionGroups[group].options[i].id as string;
    ids = {
      shawarma: s.id,
      regular: s.variants[0].id,
      large: s.variants[1].id,
      cheese: option(0, 0),
      garlic: option(0, 1),
      pickles: option(0, 2),
      saj: option(1, 0),
      samoon: option(1, 1),
      tea: tea.body.data.id,
      soldOut: soldOut.body.data.id,
      secret: hiddenProduct.body.data.id,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  it('lists active branches serving a point, with open-now; nothing outside coverage', async () => {
    // Test markets all cover Crater (DC-003): the market is named explicitly.
    const near = await http()
      .get(`/api/v1/stores?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${geo.marketId}`)
      .expect(200);
    const mine = near.body.data.find((s: { id: string }) => s.id === shop.storeId);
    expect(mine).toMatchObject({
      currency: { code: 'YER', exponent: 2 },
      timezone: 'Asia/Aden',
      openNow: { open: true, reason: 'OPEN' },
    });
    expect(mine).not.toHaveProperty('inventoryMode');
    expect(mine).not.toHaveProperty('deliveryMode');
    const far = await http()
      .get(`/api/v1/stores?lat=${OUTSIDE.lat}&lng=${OUTSIDE.lng}`)
      .expect(200);
    expect(far.body.data.some((s: { id: string }) => s.id === shop.storeId)).toBe(false);
    expect((await http().get('/api/v1/stores?lat=200&lng=45')).status).toBe(400);
  });

  it('hides paused branches and branches of merchants that are not active', async () => {
    const other = await world.merchantWithStore(ops, geo);
    await http().get(`/api/v1/stores/${other.storeId}`).expect(200);
    await http()
      .post(`/api/v1/merchant/stores/${other.storeId}/status`)
      .set(other.owner)
      .send({ status: 'PAUSED' })
      .expect(200);
    await http().get(`/api/v1/stores/${other.storeId}`).expect(404);
    await http()
      .post(`/api/v1/merchant/stores/${other.storeId}/status`)
      .set(other.owner)
      .send({ status: 'ACTIVE' })
      .expect(200);
    await http()
      .post(`/api/v1/admin/merchants/${other.merchantId}/status`)
      .set(ops)
      .send({ status: 'SUSPENDED', reason: 'compliance review' })
      .expect(200);
    const gone = await http().get(`/api/v1/stores/${other.storeId}`);
    expect(gone.status).toBe(404);
    expect(gone.body.error.code).toBe('STORE_NOT_FOUND');
    await http().get(`/api/v1/categories?storeId=${other.storeId}`).expect(404);
  });

  it('shows only active categories and available products; never stock quantities', async () => {
    const cats = await http().get(`/api/v1/categories?storeId=${shop.storeId}`).expect(200);
    expect(cats.body.data.map((c: { name: string }) => c.name)).toEqual(['Mains']);
    const products = await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(200);
    const names = products.body.data.map((p: { name: string }) => p.name).sort();
    expect(names).toEqual(['Shawarma', 'Tea']);
    const search = await http().get(`/api/v1/stores/${shop.storeId}/products?q=shaw`).expect(200);
    expect(search.body.data).toHaveLength(1);
    const detail = await http().get(`/api/v1/products/${ids.shawarma}`).expect(200);
    expect(detail.body.data.variants).toHaveLength(2);
    expect(detail.body.data.optionGroups[1]).toMatchObject({
      name: 'Bread',
      minSelect: 1,
      maxSelect: 1,
    });
    expect(JSON.stringify(detail.body.data)).not.toMatch(/onHand|reserved/);
    await http().get(`/api/v1/products/${ids.secret}`).expect(404);
  });

  it('prices valid selections from the live catalog and rejects invalid ones', async () => {
    const catalog = app.get(CatalogQueries);
    const prisma = app.get(PrismaService);
    const lines = await catalog.priceLines(prisma, shop.storeId, [
      {
        productId: ids.shawarma,
        variantId: ids.large,
        optionIds: [ids.cheese, ids.saj],
        quantity: 2,
      },
      { productId: ids.tea, quantity: 3 },
    ]);
    expect(lines[0]).toMatchObject({
      variantName: 'Large',
      unitPriceMinor: 200000n,
      options: [
        { name: 'Cheese', priceMinor: 20000n },
        { name: 'Saj', priceMinor: 0n },
      ],
      quantity: 2,
    });
    expect(lines[1]).toMatchObject({ unitPriceMinor: 30000n, variantId: null, options: [] });

    const fails = async (selection: Record<string, unknown>) => {
      try {
        await catalog.priceLines(prisma, shop.storeId, [{ quantity: 1, ...selection } as never]);
      } catch (error) {
        return (error as { code: string }).code;
      }
      return 'OK';
    };
    expect(await fails({ productId: ids.shawarma, optionIds: [ids.saj] })).toBe(
      'INVALID_SELECTION',
    );
    expect(await fails({ productId: ids.shawarma, variantId: ids.large, optionIds: [] })).toBe(
      'INVALID_SELECTION',
    ); // bread is required
    expect(
      await fails({
        productId: ids.shawarma,
        variantId: ids.large,
        optionIds: [ids.saj, ids.samoon],
      }),
    ).toBe('INVALID_SELECTION'); // one bread only
    expect(
      await fails({
        productId: ids.shawarma,
        variantId: ids.regular,
        optionIds: [ids.saj, ids.cheese, ids.garlic, ids.pickles],
      }),
    ).toBe('INVALID_SELECTION'); // at most 2 extras
    expect(await fails({ productId: ids.tea, optionIds: [ids.cheese] })).toBe('INVALID_SELECTION');
    expect(await fails({ productId: ids.tea, variantId: ids.large })).toBe('INVALID_SELECTION');
    expect(await fails({ productId: ids.soldOut })).toBe('ITEM_UNAVAILABLE');
    expect(await fails({ productId: ids.secret })).toBe('ITEM_UNAVAILABLE');
    const other = await world.merchantWithStore(ops, geo);
    await expect(
      catalog.priceLines(prisma, other.storeId, [{ productId: ids.tea, quantity: 1 }]),
    ).rejects.toMatchObject({ code: 'ITEM_UNAVAILABLE' });
  });
});
