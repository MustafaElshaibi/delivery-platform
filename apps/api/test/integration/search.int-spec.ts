import type { INestApplication } from '@nestjs/common';
import { searchTerms } from '../../src/common/search/search-terms.js';
import { readSearchTerms, withStatementTimeout } from '../../src/platform/database/search.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE } from '../helpers/marketplace.js';

interface Result {
  store: { id: string; openNow: { open: boolean }; opensNext: unknown };
  products: {
    id: string;
    name: string;
    description: string | null;
    priceMinor: string;
    requiresPrescription: boolean;
    available: boolean;
  }[];
  moreProducts: boolean;
}

/** T-CATALOG-006: search across stores and products near the customer. */
describe('Search (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let prisma: PrismaService;
  let ops: Auth;
  type Geo = { marketId: string; cityId: string; areaId: string };
  let geo: Geo;
  let elsewhere: Geo;
  type Shop = { merchantId: string; storeId: string; owner: Auth; categoryId: string };
  const http = () => world.http();

  async function shop(at: Geo, name: string, nameAr: string | null = null): Promise<Shop> {
    const made = await world.merchantWithStore(ops, at);
    await http()
      .patch(`/api/v1/merchant/stores/${made.storeId}`)
      .set(made.owner)
      .send({ name, nameAr })
      .expect(200);
    return { ...made, categoryId: await category(made, 'Menu') };
  }

  async function category(s: { storeId: string; owner: Auth }, name: string): Promise<string> {
    const res = await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/categories`)
      .set(s.owner)
      .send({ name })
      .expect(201);
    return res.body.data.id as string;
  }

  async function product(s: Shop, name: string, body: Record<string, unknown> = {}) {
    const res = await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/products`)
      .set(s.owner)
      .send({ categoryId: s.categoryId, name, priceMinor: '1000', ...body })
      .expect(201);
    return res.body.data as { id: string; variants: { id: string }[] };
  }

  const search = (q: string, extra: Record<string, string | number> = {}) =>
    http()
      .get('/api/v1/search')
      .query({ lat: CRATER.lat, lng: CRATER.lng, marketId: geo.marketId, q, ...extra });

  async function results(q: string, extra: Record<string, string | number> = {}) {
    const res = await search(q, extra).expect(200);
    return res.body.data as Result[];
  }
  const storeIds = async (q: string) => (await results(q)).map((r) => r.store.id);
  const productNames = async (q: string) =>
    (await results(q)).flatMap((r) => r.products.map((p) => p.name));

  let bakery: Shop;
  let grill: Shop;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    elsewhere = await world.geography(ops);

    bakery = await shop(geo, 'Al Amal Bakery', 'مَخْبَزُ الأمــل');
    await product(bakery, 'Arabic Bread', { nameAr: 'خبز عربي' });
    await product(bakery, 'Qishta cake', { nameAr: 'كيكة القشطة' });
    await product(bakery, 'Box of ١٢ eggs', { nameAr: 'بيض ۱۲ حبة' });

    grill = await shop(geo, 'Aden Grill', 'مشويات عدن');
    await product(grill, 'Grilled fish', { nameAr: 'سمك مشوي' });
  });

  afterAll(async () => {
    await app.close();
  });

  it('spells stored text and query the same way in the database', async () => {
    const normalize = async (text: string) => (await readSearchTerms(prisma, text)).text;
    for (const [from, to] of [
      ['أإآٱ', 'اااا'],
      ['شَاوِرْمَا', 'شاورما'],
      ['مـــطعم', 'مطعم'],
      ['قهوة', 'قهوه'],
      ['مستشفى', 'مستشفي'],
      ['مؤسسة شاطئ', 'موسسه شاطي'],
      ['ا\u0654مل', 'امل'],
      ['ﻻبن', 'لابن'],
      ['کیک', 'كيك'],
      ['٠١٢٣٤٥٦٧٨٩ ۰۱۲۳۴۵۶۷۸۹', '0123456789 0123456789'],
      ['  Two\t\u00a0 WORDS\u200f ', 'two words'],
    ]) {
      expect(await normalize(from!)).toBe(to);
    }
  });

  it('matches Arabic spelling forms in store and product names, whichever side has them', async () => {
    expect(await storeIds('مخبز الامل')).toEqual([bakery.storeId]);
    expect(await storeIds('الأمل')).toEqual([bakery.storeId]);
    expect(await productNames('القشطه')).toEqual(['Qishta cake']);
    expect(await productNames('كيكه القِشْطَة')).toEqual(['Qishta cake']);
    expect(await productNames('خُبْز عربى')).toEqual(['Arabic Bread']);
    expect(await productNames('12')).toEqual(['Box of ١٢ eggs']);
    expect(await productNames('١٢ حبه')).toEqual(['Box of ١٢ eggs']);
    expect(await productNames('مشوى')).toEqual(['Grilled fish']);
  });

  it('wants every word, in any order, anywhere inside a name, in either language', async () => {
    expect(await productNames('bread arabic')).toEqual(['Arabic Bread']);
    expect(await productNames('RAB rea')).toEqual(['Arabic Bread']);
    expect(await productNames('bread عربي')).toEqual(['Arabic Bread']);
    expect(await results('arabic fish')).toEqual([]);
    expect(await storeIds('grill aden')).toEqual([grill.storeId]);
    expect(await storeIds('مشويات')).toEqual([grill.storeId]);
  });

  it('treats %, _ and backslash as plain characters', async () => {
    const odd = await shop(geo, 'Zed 100% Juice', 'under_score back\\slash');
    expect(await storeIds('100%')).toEqual([odd.storeId]);
    expect(await storeIds('r_s')).toEqual([odd.storeId]);
    expect(await storeIds('k\\s')).toEqual([odd.storeId]);
    for (const q of ['%%', '__', '\\\\', 'z%d', 'gr_ll', "'; DROP TABLE stores; --"]) {
      expect(await results(q)).toEqual([]);
    }
  });

  it('refuses a text that is too short, too long or too many words', async () => {
    for (const q of ['a', 'ـــً', '   ', 'x'.repeat(61), 'a b c d e f g', '\u0000ab']) {
      const res = await search(q).expect(400);
      expect(['SEARCH_QUERY_INVALID', 'VALIDATION_FAILED']).toContain(res.body.error.code);
    }
    await search('x'.repeat(60)).expect(200);
    await search('ab', { limit: 21 }).expect(400);
    await http().get('/api/v1/search').query({ q: 'ab' }).expect(400);
    const foreign = await search('ab', { cursor: 'bm9uc2Vuc2U' }).expect(400);
    expect(foreign.body.error.code).toBe('INVALID_CURSOR');
  });

  it('never matches an inactive, deleted, sold-out or hidden product or category', async () => {
    const s = await shop(geo, 'Hidden Things');
    const inactive = await product(s, 'Vanishing inactive');
    const deleted = await product(s, 'Vanishing deleted');
    const soldOut = await product(s, 'Vanishing soldout');
    const hiddenCategory = await category(s, 'Secret');
    await product(s, 'Vanishing hidden', { categoryId: hiddenCategory });
    expect((await results('vanishing'))[0]!.products).toHaveLength(3);
    const base = `/api/v1/merchant/stores/${s.storeId}`;
    await http()
      .patch(`${base}/categories/${hiddenCategory}`)
      .set(s.owner)
      .send({ isActive: false })
      .expect(200);
    await prisma.product.update({ where: { id: inactive.id }, data: { isActive: false } });
    await http().delete(`${base}/products/${deleted.id}`).set(s.owner).expect(200);
    await http()
      .put(`${base}/products/${soldOut.id}/availability`)
      .set(s.owner)
      .send({ available: false })
      .expect(200);
    expect(await results('vanishing')).toEqual([]);
  });

  it('lists prescription products as marked, prices from the cheapest variant', async () => {
    const s = await shop(geo, 'Corner Pharmacy');
    await product(s, 'Remedyx strong', { requiresPrescription: true });
    const sized = await product(s, 'Remedyx syrup', {
      variants: [
        { name: 'Small', priceMinor: '700' },
        { name: 'Big', priceMinor: '900' },
      ],
    });
    const [found] = await results('remedyx');
    expect(found!.products.map((p) => [p.name, p.priceMinor, p.requiresPrescription])).toEqual([
      ['Remedyx strong', '1000', true],
      ['Remedyx syrup', '700', false],
    ]);
    expect(found!.products.every((p) => p.available)).toBe(true);
    await prisma.productVariant.updateMany({
      where: { productId: sized.id },
      data: { isAvailable: false },
    });
    expect((await results('remedyx syrup'))[0]!.products[0]).toMatchObject({ available: false });
  });

  it('shows at most 3 matching products and says when there are more', async () => {
    const s = await shop(geo, 'Many Things');
    for (const [i, name] of ['Old plumjam', 'Plumjam b', 'Plumjam a', 'Plumjam c'].entries()) {
      await product(s, name, { sortOrder: i });
    }
    const [found] = await results('plumjam');
    // A name that starts with the text first, then the menu's order.
    expect(found!.products.map((p) => p.name)).toEqual(['Plumjam b', 'Plumjam a', 'Plumjam c']);
    expect(found!.moreProducts).toBe(true);
    expect((await results('old plumjam'))[0]!.moreProducts).toBe(false);
  });

  it('finds products by description, after those found by name', async () => {
    const named = await shop(geo, 'Zanzibar Named');
    await product(named, 'Tamarind juice', { description: 'Cold and sour' });
    const described = await shop(geo, 'Zanzibar Described');
    // First in the menu, but only its description has the word.
    const lamb = await product(described, 'Lamb zurbian', {
      sortOrder: 0,
      description: 'Rice with tamarind, صَلْصَة التمر الهندي',
    });
    await product(described, 'Old tamarind mix', { sortOrder: 1 });
    await product(described, 'Tamarind paste', { sortOrder: 2 });
    const only = await shop(geo, 'Zanzibar Only');
    await product(only, 'Plain bowl', { description: 'With tamarind' });

    const all = await results('tamarind');
    // Same match for the first two: by distance, then id.
    expect(all.map((r) => r.store.id)).toEqual([
      ...[named.storeId, described.storeId].sort(),
      only.storeId,
    ]);
    const menu = all.find((r) => r.store.id === described.storeId)!;
    expect(menu.products.map((p) => [p.name, p.description])).toEqual([
      ['Tamarind paste', null],
      ['Old tamarind mix', null],
      ['Lamb zurbian', 'Rice with tamarind, صَلْصَة التمر الهندي'],
    ]);
    // One word from the name and one from the description; Arabic spelling forms.
    expect(await productNames('zurbian tamarind')).toEqual(['Lamb zurbian']);
    expect(await productNames('صلصه')).toEqual(['Lamb zurbian']);
    expect(await productNames('plain tamarind sour')).toEqual([]);

    // Pages keep the order across the two kinds of match.
    const first = await search('tamarind', { limit: 2 }).expect(200);
    const second = await search('tamarind', {
      limit: 2,
      cursor: first.body.meta.nextCursor as string,
    }).expect(200);
    expect(second.body.data.map((r: Result) => r.store.id)).toEqual([only.storeId]);
    expect(second.body.meta.nextCursor).toBeNull();

    // An edited description is found at once, and no longer by its old words.
    await http()
      .patch(`/api/v1/merchant/stores/${described.storeId}/products/${lamb.id}`)
      .set(described.owner)
      .send({ description: null })
      .expect(200);
    expect(await productNames('zurbian tamarind')).toEqual([]);
  });

  it('answers only for branches the store list would show at the point', async () => {
    const marker = async (at: Geo, name: string) => {
      const s = await shop(at, `Quokka ${name}`);
      await product(s, `Quokka ${name} dish`);
      return s;
    };
    const shown = await marker(geo, 'shown');
    const paused = await marker(geo, 'paused');
    const suspended = await marker(geo, 'suspended');
    const uncovered = await marker(geo, 'uncovered');
    const couriers = await marker(geo, 'couriers');
    await marker(elsewhere, 'elsewhere');
    await http()
      .post(`/api/v1/merchant/stores/${paused.storeId}/status`)
      .set(paused.owner)
      .send({ status: 'PAUSED' })
      .expect(200);
    await http()
      .post(`/api/v1/admin/merchants/${suspended.merchantId}/status`)
      .set(ops)
      .send({ status: 'SUSPENDED', reason: 'compliance review' })
      .expect(200);
    await http()
      .put(`/api/v1/admin/stores/${uncovered.storeId}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE', excludedAreaIds: [geo.areaId], reason: 'not here' })
      .expect(200);
    // Only its own couriers, and it has none.
    await prisma.store.update({
      where: { id: couriers.storeId },
      data: { deliveryMode: 'STORE_ONLY' },
    });

    expect(await storeIds('quokka')).toEqual([shown.storeId]);
    expect(await productNames('quokka')).toEqual(['Quokka shown dish']);
    const list = await http()
      .get('/api/v1/stores')
      .query({ lat: CRATER.lat, lng: CRATER.lng, marketId: geo.marketId, q: 'Quokka' })
      .expect(200);
    expect(list.body.data.map((s: { id: string }) => s.id)).toEqual([shown.storeId]);

    const outside = await search('quokka', OUTSIDE).expect(200);
    expect(outside.body.data).toEqual([]);
    const ambiguous = await http()
      .get('/api/v1/search')
      .query({ lat: CRATER.lat, lng: CRATER.lng, q: 'quokka' })
      .expect(409);
    expect(ambiguous.body.error.code).toBe('MARKET_AMBIGUOUS');
    expect(await results('quokka', { type: 'GROCERY' })).toEqual([]);
    expect(await results('quokka', { type: 'RESTAURANT' })).toHaveLength(1);

    // The type switched off in the market hides its branches.
    const type = await prisma.storeType.findUniqueOrThrow({ where: { code: 'RESTAURANT' } });
    const setType = (enabled: boolean) =>
      prisma.storeTypeMarket.update({
        where: { storeTypeId_marketId: { storeTypeId: type.id, marketId: geo.marketId } },
        data: { enabled },
      });
    await setType(false);
    try {
      expect(await results('quokka')).toEqual([]);
    } finally {
      await setType(true);
    }
  });

  it('orders open first, then match quality; pages without gaps or repeats', async () => {
    const starts = await shop(geo, 'Wombat house');
    const contains = await shop(geo, 'The wombat');
    const sells = await shop(geo, 'Plain place');
    await product(sells, 'Wombat pie');
    const closedStarts = await shop(geo, 'Wombat closed');
    await http()
      .put(`/api/v1/merchant/stores/${closedStarts.storeId}/hours`)
      .set(closedStarts.owner)
      .send({ intervals: [] })
      .expect(200);
    const second = await shop(geo, 'Second plain place');
    await product(second, 'Fried wombat');
    const expected = [
      starts.storeId,
      contains.storeId,
      // Equal match and distance: by id.
      ...[sells.storeId, second.storeId].sort(),
      closedStarts.storeId,
    ];
    const all = await results('wombat');
    expect(all.map((r) => r.store.id)).toEqual(expected);
    expect(all.at(-1)!.store.openNow.open).toBe(false);

    for (const limit of [1, 2, 3]) {
      const seen: string[] = [];
      let cursor: string | null = null;
      do {
        const res: { body: { data: Result[]; meta: { nextCursor: string | null } } } = await search(
          'wombat',
          cursor === null ? { limit } : { limit, cursor },
        ).expect(200);
        expect(res.body.data.length).toBeLessThanOrEqual(limit);
        seen.push(...res.body.data.map((r) => r.store.id));
        cursor = res.body.meta.nextCursor;
      } while (cursor !== null);
      expect(seen).toEqual(expected);
    }
  });

  it('cancels a statement that runs too long', async () => {
    await expect(
      withStatementTimeout(prisma, (db) => db.$queryRaw`SELECT pg_sleep(1)::text`, 50),
    ).rejects.toMatchObject({ kind: 'UNAVAILABLE', code: 'SEARCH_TIMEOUT' });
    // The limit ends with its transaction.
    const [row] = await prisma.$queryRaw<{ statement_timeout: string }[]>`SHOW statement_timeout`;
    expect(row!.statement_timeout).not.toBe('50ms');
  });

  it('has trigram indexes the search expressions can use', async () => {
    const plan = await prisma.$transaction(async (db) => {
      await db.$executeRawUnsafe('SET LOCAL enable_seqscan = off');
      const words = searchTerms('مشوي').words;
      return db.$queryRawUnsafe<{ 'QUERY PLAN': string }[]>(
        `EXPLAIN SELECT id FROM products WHERE deleted_at IS NULL
           AND search_details LIKE '%${words[0]}%'`,
      );
    });
    expect(plan.map((r) => r['QUERY PLAN']).join('\n')).toContain('products_search_trgm_idx');
  });
});
