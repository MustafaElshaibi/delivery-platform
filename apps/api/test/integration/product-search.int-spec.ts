import { randomInt } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { foldForSearch, SEARCH_FOLDED } from '../../src/modules/catalog/domain/search-text.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE } from '../helpers/marketplace.js';

interface Found {
  store: { id: string; openNow: { open: boolean } };
  matchCount: number;
  products: { id: string; name: string; optionGroups: unknown[] }[];
}

/** T-CATALOG-006: a dish across the branches that deliver to a point. */
describe('Product search (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  type Shop = { merchantId: string; storeId: string; owner: Auth; categoryId: string };
  let grill: Shop;
  let cafe: Shop;
  const http = () => world.http();

  const open = async (
    where: { marketId: string; cityId: string },
    kind?: string,
  ): Promise<Shop> => {
    const shop = await world.merchantWithStore(ops, where, { kind });
    const category = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    return { ...shop, categoryId: category.body.data.id as string };
  };
  const product = async (shop: Shop, body: Record<string, unknown>) =>
    (
      await http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
        .set(shop.owner)
        .send({ categoryId: shop.categoryId, priceMinor: '100000', ...body })
        .expect(201)
    ).body.data.id as string;
  const search = async (q: string, point = CRATER, marketId = geo.marketId) =>
    (
      await http()
        .get('/api/v1/products/search')
        .query({ ...point, marketId, q })
        .expect(200)
    ).body.data as Found[];
  const names = (found: Found[]) => found.flatMap((f) => f.products.map((p) => p.name)).sort();

  beforeAll(async () => {
    app = await createTestApp();
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    grill = await open(geo);
    cafe = await open(geo);
    await product(grill, { name: 'Chicken shawarma', nameAr: 'شاورما دجاج' });
    await product(grill, { name: 'Beef shawarma', nameAr: 'شاورما لحم' });
    await product(grill, { name: 'Shawarma plate', nameAr: 'صحن الشاورما' });
    await product(grill, { name: 'Shawarma box', nameAr: 'بوكس شَاوَرمَا' });
    await product(cafe, { name: 'Tea', nameAr: 'شاي أحمر', description: 'Goes with shawarma' });
    await product(cafe, { name: '50% juice', nameAr: 'عصير مانجو' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('groups matches by branch: the best three, the count of all, names before descriptions', async () => {
    const found = await search('SHAWARMA');
    expect(found.map((f) => f.store.id)).toEqual([grill.storeId, cafe.storeId]);
    expect(found[0]).toMatchObject({ matchCount: 4, store: { openNow: { open: true } } });
    expect(found[0]!.products).toHaveLength(3);
    expect(found[0]!.products[0]!.optionGroups).toEqual([]);
    expect(found[1]).toMatchObject({ matchCount: 1, products: [{ name: 'Tea' }] });
  });

  it('finds Arabic however it is spelled, and needs every word', async () => {
    expect((await search('شاورما'))[0]!.matchCount).toBe(4);
    expect(names(await search('دجاج الشاورما'))).toEqual(['Chicken shawarma']);
    expect(names(await search('شاى احمر'))).toEqual(['Tea']);
    expect(await search('شاورما سمك')).toEqual([]);
  });

  it('folds in the database exactly as the API folds the query', async () => {
    const text = `${[...SEARCH_FOLDED.keys()].join('x')} ZURBIAN بيت الزربيان`;
    const [row] = await app.get(PrismaService).$queryRaw<{ folded: string }[]>`
      SELECT search_fold(${text}) AS folded`;
    expect(row!.folded).toBe(foldForSearch(text));
  });

  it('finds a product under its new name after it is renamed', async () => {
    const id = await product(cafe, { name: 'Karak' });
    expect(await search('karak')).toHaveLength(1);
    await http()
      .patch(`/api/v1/merchant/stores/${cafe.storeId}/products/${id}`)
      .set(cafe.owner)
      .send({ name: 'Milk brew' })
      .expect(200);
    expect(await search('karak')).toEqual([]);
    expect(await search('milk brew')).toHaveLength(1);
  });

  it('takes wildcards, quotes and marks as plain text', async () => {
    expect(names(await search('50%'))).toEqual(['50% juice']);
    expect(await search('%%')).toEqual([]);
    expect(await search('__')).toEqual([]);
    expect(await search('\\\\')).toEqual([]);
    expect(await search("'; --")).toEqual([]);
    expect(await search('ّّ')).toEqual([]);
  });

  it('leaves out what cannot be ordered: hidden, sold out, deleted, hidden category', async () => {
    const shop = await open(geo);
    const base = `/api/v1/merchant/stores/${shop.storeId}`;
    const kept = await product(shop, { name: 'Mandi kept' });
    const soldOut = await product(shop, { name: 'Mandi sold out' });
    const hidden = await product(shop, { name: 'Mandi hidden' });
    const deleted = await product(shop, { name: 'Mandi deleted' });
    await http()
      .put(`${base}/products/${soldOut}/availability`)
      .set(shop.owner)
      .send({ available: false })
      .expect(200);
    await http()
      .patch(`${base}/products/${hidden}`)
      .set(shop.owner)
      .send({ isActive: false })
      .expect(200);
    const gone = await http().delete(`${base}/products/${deleted}`).set(shop.owner);
    expect(gone.status).toBeLessThan(300);
    const found = await search('mandi');
    expect(found).toMatchObject([{ matchCount: 1, products: [{ id: kept }] }]);
    await http()
      .patch(`${base}/categories/${shop.categoryId}`)
      .set(shop.owner)
      .send({ isActive: false })
      .expect(200);
    expect(await search('mandi')).toEqual([]);
  });

  it('shows open branches first and leaves out paused ones', async () => {
    const shut = await open(geo);
    const other = await open(geo);
    await product(shut, { name: 'Saltah one' });
    await product(shut, { name: 'Saltah two' });
    await product(other, { name: 'Saltah' });
    expect((await search('saltah')).map((f) => f.store.id)).toEqual([shut.storeId, other.storeId]);
    await http()
      .put(`/api/v1/merchant/stores/${shut.storeId}/hours`)
      .set(shut.owner)
      .send({ intervals: [] })
      .expect(200);
    expect((await search('saltah')).map((f) => f.store.id)).toEqual([other.storeId, shut.storeId]);
    await http()
      .post(`/api/v1/merchant/stores/${other.storeId}/status`)
      .set(other.owner)
      .send({ status: 'PAUSED' })
      .expect(200);
    expect((await search('saltah')).map((f) => f.store.id)).toEqual([shut.storeId]);
  });

  it('follows the store type: off in the market is not found, a hidden address stays hidden', async () => {
    const types = '/api/v1/admin/store-types';
    const code = `KITCHEN_${randomInt(0, 1e9)}`;
    const created = await http()
      .post(types)
      .set(ops)
      .send({
        code,
        name: code,
        nameAr: 'مطبخ',
        icon: 'home_kitchen',
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        hidesAddress: true,
      })
      .expect(201);
    const offer = (enabled: boolean) =>
      http()
        .put(`${types}/${created.body.data.id as string}/markets/${geo.marketId}`)
        .set(ops)
        .send({ enabled })
        .expect(200);
    await offer(true);
    const kitchen = await open(geo, code);
    await product(kitchen, { name: 'Aseed' });
    const [found] = await search('aseed');
    expect(found!.store).toMatchObject({ id: kitchen.storeId, type: { code }, addressText: '' });
    await offer(false);
    expect(await search('aseed')).toEqual([]);
  });

  it('stays in the market and coverage of the point', async () => {
    const elsewhere = await world.geography(ops);
    const far = await open(elsewhere);
    await product(far, { name: 'Fahsa' });
    expect(await search('fahsa')).toEqual([]);
    expect(await search('fahsa', CRATER, elsewhere.marketId)).toHaveLength(1);
    expect(await search('fahsa', OUTSIDE, elsewhere.marketId)).toEqual([]);
    const ambiguous = await http()
      .get('/api/v1/products/search')
      .query({ ...CRATER, q: 'fahsa' });
    expect(ambiguous.status).toBe(409);
    expect(ambiguous.body.error.code).toBe('MARKET_AMBIGUOUS');
  });

  it('refuses a query that is missing, too short or too long', async () => {
    for (const q of [undefined, 'a', 'a'.repeat(81)]) {
      const query = { ...CRATER, marketId: geo.marketId, ...(q ? { q } : {}) };
      expect((await http().get('/api/v1/products/search').query(query)).status).toBe(400);
    }
  });
});
