import { jest } from '@jest/globals';
import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CatalogService } from '../../src/modules/catalog/application/catalog.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

const HEADER =
  'product_id,variant_id,category,category_ar,name,name_ar,description,variant,variant_ar,price,requires_prescription';

interface Shop {
  merchantId: string;
  storeId: string;
  owner: Auth;
}
interface Preview {
  fingerprint: string;
  canImport: boolean;
  errorCount: number;
  unchanged: number;
  errors: { row: number; column: string; code: string }[];
  creates: { name: string; priceMinor: string }[];
  updates: { name: string; changes: { field: string; from: string | null; to: string }[] }[];
  newCategories: { name: string }[];
}

/**
 * T-CATALOG-007 (D-070): a checked preview, then one all-or-nothing save, against real PostgreSQL
 * and Redis.
 */
describe('Catalogue import from a file (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string };
  let other: Shop;
  const http = () => world.http();

  const base = (storeId: string) => `/api/v1/merchant/stores/${storeId}`;
  const encode = (text: string) => Buffer.from(text, 'utf8').toString('base64');
  const csv = (...rows: string[]) => [HEADER, ...rows].join('\r\n');

  const preview = (shop: Shop, text: string, auth = shop.owner) =>
    http()
      .post(`${base(shop.storeId)}/catalog/import/preview`)
      .set(auth)
      .send({ fileBase64: encode(text) });
  const previewed = async (shop: Shop, text: string) =>
    (await preview(shop, text).expect(200)).body.data as Preview;
  const confirm = (
    shop: Shop,
    text: string,
    fingerprint: string,
    options: { key?: string; auth?: Auth } = {},
  ) =>
    http()
      .post(`${base(shop.storeId)}/catalog/import`)
      .set(options.auth ?? shop.owner)
      .set('Idempotency-Key', options.key ?? randomUUID())
      .send({ fileBase64: encode(text), fingerprint });
  const download = async (shop: Shop, language = 'en') =>
    (
      await http()
        .get(`${base(shop.storeId)}/catalog/import/file?language=${language}`)
        .set(shop.owner)
        .expect(200)
    ).body.data as { content: string; rows: number };
  const productCount = (storeId: string) => db.product.count({ where: { storeId } });

  const shop = async (kind = 'RESTAURANT') => world.merchantWithStore(ops, geo, { kind });

  async function addCategory(s: Shop, name: string, nameAr?: string) {
    const res = await http()
      .post(`${base(s.storeId)}/categories`)
      .set(s.owner)
      .send({ name, ...(nameAr ? { nameAr } : {}) })
      .expect(201);
    return res.body.data.id as string;
  }
  async function addProduct(s: Shop, categoryId: string, body: Record<string, unknown>) {
    const res = await http()
      .post(`${base(s.storeId)}/products`)
      .set(s.owner)
      .send({ categoryId, priceMinor: '50000', ...body })
      .expect(201);
    return res.body.data as { id: string; variants: { id: string; name: string }[] };
  }

  /** A member of the merchant, invited by its owner, signed in to the portal. */
  async function member(s: Shop, role: 'MANAGER' | 'STAFF', storeIds: string[]): Promise<Auth> {
    const email = `${role.toLowerCase()}-${rand()}@example.test`;
    const invitation = await http()
      .post(`/api/v1/merchant/merchants/${s.merchantId}/invitations`)
      .set(s.owner)
      .send({ email, role, storeIds })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: invitation.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(200);
    return secondFactor(app, email, login.body.data);
  }

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    world = marketplace(app);
    const redis = app.get(RedisService);
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    other = await shop();
  });

  afterAll(async () => {
    await app.close();
  });

  it('gives an empty branch the titles only, in the language asked for', async () => {
    const s = await shop();
    const english = await download(s);
    expect(english.rows).toBe(0);
    expect(english.content.startsWith('\ufeff"product_id","variant_id"')).toBe(true);
    expect((await download(s, 'ar')).content).toContain('"السعر"');
  });

  it('previews without saving, then saves everything once with exact amounts and audit rows', async () => {
    const s = await shop('GROCERY');
    const text =
      '\ufeff' +
      csv(
        ',,Drinks,مشروبات,Water,ماء,"Cold, ""still""",,,١٬٥٠٠٫٥٠,',
        ',,Drinks,,Juice,,,Small,صغير,100.10,',
        ',,Drinks,,Juice,,,Large,,10000000000000.00,',
        ',,Medicine,,Aspirin,,,,,0.07,yes',
      );
    const plan = await previewed(s, text);
    expect(plan).toMatchObject({ canImport: true, errorCount: 0 });
    expect(plan.newCategories.map((c) => c.name)).toEqual(['Drinks', 'Medicine']);
    expect(plan.creates.map((c) => [c.name, c.priceMinor])).toEqual([
      ['Water', '150050'],
      ['Juice', '10010'],
      ['Aspirin', '7'],
    ]);
    expect(await productCount(s.storeId)).toBe(0);
    expect(await db.category.count({ where: { storeId: s.storeId } })).toBe(0);

    const saved = await confirm(s, text, plan.fingerprint).expect(200);
    expect(saved.body.data).toEqual({
      createdProducts: 3,
      updatedProducts: 0,
      createdCategories: 2,
    });
    const products = await db.product.findMany({
      where: { storeId: s.storeId },
      include: { variants: { orderBy: { sortOrder: 'asc' } } },
    });
    const byName = new Map(products.map((p) => [p.name, p]));
    expect(byName.get('Water')).toMatchObject({
      priceMinor: 150050n,
      nameAr: 'ماء',
      description: 'Cold, "still"',
    });
    expect(byName.get('Juice')!.variants.map((v) => [v.name, v.priceMinor])).toEqual([
      ['Small', 10010n],
      ['Large', 1_000_000_000_000_000n],
    ]);
    expect(byName.get('Aspirin')).toMatchObject({ requiresPrescription: true, priceMinor: 7n });
    // A grocery branch counts stock: one row per sellable unit, none invented.
    const stock = await db.inventoryItem.findMany({ where: { storeId: s.storeId } });
    expect(stock.map((i) => i.onHand)).toEqual([0, 0, 0, 0]);
    const audit = await db.auditLog.findMany({
      where: { resourceId: { in: [s.storeId, byName.get('Water')!.id] } },
    });
    expect(audit.map((a) => a.action)).toEqual(
      expect.arrayContaining(['catalog.imported', 'catalog.product_created']),
    );
  });

  it('round-trips the downloaded file, then changes only what was edited', async () => {
    const s = await shop();
    const categoryId = await addCategory(s, 'Grill', 'مشويات');
    const kebab = await addProduct(s, categoryId, { name: '=Kebab', description: 'line\nbreak' });
    const pizza = await addProduct(s, categoryId, {
      name: 'Pizza',
      variants: [
        { name: 'Small', priceMinor: '100000' },
        { name: 'Large', priceMinor: '200000' },
      ],
    });
    const gone = await addProduct(s, categoryId, { name: 'Removed' });
    await http()
      .delete(`${base(s.storeId)}/products/${gone.id}`)
      .set(s.owner)
      .expect(200);

    const file = await download(s);
    expect(file.rows).toBe(3);
    // A name a spreadsheet would run as a formula is disarmed in the file.
    expect(file.content).toContain('"\'=Kebab"');
    for (const language of ['en', 'ar']) {
      const same = await previewed(s, (await download(s, language)).content);
      expect(same).toMatchObject({ errorCount: 0, unchanged: 2, canImport: false, updates: [] });
    }

    const edited = file.content.replace('"2000.00"', '"2250.00"').replace('"Pizza"', '"Pie"');
    // The size row still says the old name, so the two rows of one product disagree.
    const disagreeing = await previewed(s, edited);
    expect(disagreeing.errors.map((e) => e.code)).toEqual(['CONFLICTING_ROWS']);
    const fixed = edited.replaceAll('"Pizza"', '"Pie"');
    const plan = await previewed(s, fixed);
    expect(plan.updates).toHaveLength(1);
    expect(plan.updates[0]!.changes).toMatchObject([
      { field: 'name', from: 'Pizza', to: 'Pie' },
      { field: 'variantPrice', from: '200000', to: '225000', size: 'Large' },
    ]);
    await confirm(s, fixed, plan.fingerprint).expect(200);
    const after = await db.product.findUniqueOrThrow({
      where: { id: pizza.id },
      include: { variants: true },
    });
    expect(after.name).toBe('Pie');
    expect(after.variants.map((v) => v.priceMinor).sort()).toEqual([100000n, 225000n]);
    const untouched = await db.product.findUniqueOrThrow({ where: { id: kebab.id } });
    expect(untouched).toMatchObject({ name: '=Kebab', version: 0, deletedAt: null });
  });

  it('leaves a product the file does not mention alone and never deletes', async () => {
    const s = await shop();
    const categoryId = await addCategory(s, 'Main');
    const kept = await addProduct(s, categoryId, { name: 'Kept' });
    const text = csv(',,Main,,Added,,,,,10,');
    const plan = await previewed(s, text);
    await confirm(s, text, plan.fingerprint).expect(200);
    const row = await db.product.findUniqueOrThrow({ where: { id: kept.id } });
    expect(row).toMatchObject({ deletedAt: null, isActive: true, version: 0 });
    expect(await productCount(s.storeId)).toBe(2);
  });

  it('shows every error with its row and column, and saves nothing while there is one', async () => {
    const s = await shop();
    const text = csv(',,Main,,Good,,,,,10,', ',,Main,,Bad,,,,,"1,500",', ',,Main,,,,,,,1.005,');
    const plan = await previewed(s, text);
    expect(plan.canImport).toBe(false);
    expect(plan.errors.map((e) => [e.row, e.column, e.code])).toEqual([
      [3, 'price', 'AMBIGUOUS_AMOUNT'],
      [4, 'price', 'TOO_PRECISE'],
      [4, 'name', 'REQUIRED'],
    ]);
    const refused = await confirm(s, text, plan.fingerprint).expect(422);
    expect(refused.body.error.code).toBe('IMPORT_HAS_ERRORS');
    expect(await productCount(s.storeId)).toBe(0);
    expect(await db.category.count({ where: { storeId: s.storeId } })).toBe(0);
  });

  it('rolls everything back when a write fails half way', async () => {
    const s = await shop();
    const text = csv(',,Main,,One,,,,,10,', ',,Main,,Two,,,,,20,');
    const plan = await previewed(s, text);
    // The second product fails after the category, the first product and its audit row were written.
    const catalog = app.get(CatalogService);
    const write = catalog.createProductIn.bind(catalog);
    let calls = 0;
    const spy = jest.spyOn(catalog, 'createProductIn').mockImplementation(async (...args) => {
      calls += 1;
      if (calls === 2) throw new Error('refused by the test');
      return write(...args);
    });
    try {
      await confirm(s, text, plan.fingerprint).expect(500);
    } finally {
      spy.mockRestore();
    }
    expect(calls).toBe(2);
    expect(await productCount(s.storeId)).toBe(0);
    expect(await db.category.count({ where: { storeId: s.storeId } })).toBe(0);
    // The key and the preview are still good: a retry saves it.
    await confirm(s, text, plan.fingerprint).expect(200);
    expect(await productCount(s.storeId)).toBe(2);
  });

  it('does not import twice: the same key replays, a new key is refused', async () => {
    const s = await shop();
    const text = csv(',,Main,,Only,,,,,10,');
    const plan = await previewed(s, text);
    const key = randomUUID();
    const first = await confirm(s, text, plan.fingerprint, { key }).expect(200);
    const again = await confirm(s, text, plan.fingerprint, { key }).expect(200);
    expect(again.body.data).toEqual(first.body.data);
    expect(again.headers['idempotent-replayed']).toBe('true');
    const stale = await confirm(s, text, plan.fingerprint).expect(409);
    expect(stale.body.error.code).toBe('CATALOG_CHANGED');
    const reused = await confirm(s, csv(',,Main,,Other,,,,,10,'), plan.fingerprint, { key });
    expect(reused.body.error.code).toBe('IDEMPOTENCY_KEY_REUSED');
    expect(await productCount(s.storeId)).toBe(1);
  });

  it('refuses a confirmation after the catalogue or the file changed, or without a key', async () => {
    const s = await shop();
    const categoryId = await addCategory(s, 'Main');
    const item = await addProduct(s, categoryId, { name: 'Item' });
    const text = csv(`${item.id},,,,,,,,,900,`);
    const plan = await previewed(s, text);

    const otherFile = await confirm(s, csv(`${item.id},,,,,,,,,1,`), plan.fingerprint).expect(409);
    expect(otherFile.body.error.code).toBe('CATALOG_CHANGED');
    await http()
      .post(`${base(s.storeId)}/catalog/import`)
      .set(s.owner)
      .send({ fileBase64: encode(text), fingerprint: plan.fingerprint })
      .expect(400);

    // A sold-out switch is not a change of the catalogue the file edits.
    await http()
      .put(`${base(s.storeId)}/products/${item.id}/availability`)
      .set(s.owner)
      .send({ available: false })
      .expect(200);
    const fresh = await previewed(s, text);
    expect(fresh.fingerprint).toBe(plan.fingerprint);

    await http()
      .patch(`${base(s.storeId)}/products/${item.id}`)
      .set(s.owner)
      .send({ priceMinor: '60000' })
      .expect(200);
    const stale = await confirm(s, text, plan.fingerprint).expect(409);
    expect(stale.body.error.code).toBe('CATALOG_CHANGED');
    expect((await db.product.findUniqueOrThrow({ where: { id: item.id } })).priceMinor).toBe(
      60000n,
    );
  });

  it('saves one of two confirmations that arrive together', async () => {
    const s = await shop();
    const rows = Array.from({ length: 40 }, (_, i) => `,,Main,,Item ${i},,,,,10,`);
    const text = csv(...rows);
    const plan = await previewed(s, text);
    const results = await Promise.all([
      confirm(s, text, plan.fingerprint),
      confirm(s, text, plan.fingerprint),
    ]);
    expect(results.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(results.find((r) => r.status === 409)!.body.error.code).toBe('CATALOG_CHANGED');
    expect(await productCount(s.storeId)).toBe(40);

    // The same key twice at once: one save; the other waits its turn or replays.
    const more = csv(',,Main,,Extra,,,,,10,');
    const next = await previewed(s, more);
    const key = randomUUID();
    const twice = await Promise.all([
      confirm(s, more, next.fingerprint, { key }),
      confirm(s, more, next.fingerprint, { key }),
    ]);
    expect(twice.map((r) => r.status)).toContain(200);
    expect(await productCount(s.storeId)).toBe(41);
  });

  it('never loses an edit made while it saves', async () => {
    const rows = Array.from({ length: 30 }, (_, i) => `,,Main,,Bulk ${i},,,,,10,`);
    for (let round = 0; round < 3; round += 1) {
      const s = await shop();
      const categoryId = await addCategory(s, 'Main');
      const item = await addProduct(s, categoryId, { name: 'Item' });
      const text = csv(`${item.id},,,,,,,,,700,`, ...rows);
      const plan = await previewed(s, text);
      const [saved, edited] = await Promise.all([
        confirm(s, text, plan.fingerprint),
        http()
          .patch(`${base(s.storeId)}/products/${item.id}`)
          .set(s.owner)
          .send({ priceMinor: '80000' }),
      ]);
      expect(edited.status).toBe(200);
      // Either the edit came first and the import was refused, or it came after the import.
      expect([200, 409]).toContain(saved.status);
      const price = (await db.product.findUniqueOrThrow({ where: { id: item.id } })).priceMinor;
      expect(price).toBe(80000n);
      expect(await productCount(s.storeId)).toBe(saved.status === 200 ? 31 : 1);
    }
  });

  it('serves only the branch of a member who may edit the catalogue', async () => {
    const s = await shop();
    const categoryId = await addCategory(s, 'Main');
    await addProduct(s, categoryId, { name: 'Mine' });
    const theirCategory = await addCategory(other, `Theirs ${rand()}`);
    const theirs = await addProduct(other, theirCategory, { name: 'Theirs' });
    const text = csv(',,Main,,New,,,,,10,');
    const plan = await previewed(s, text);

    // Another merchant's owner: the branch does not exist for them.
    await preview(s, text, other.owner).expect(404);
    await confirm(s, text, plan.fingerprint, { auth: other.owner }).expect(404);
    await http()
      .get(`${base(s.storeId)}/catalog/import/file`)
      .set(other.owner)
      .expect(404);
    // Branch staff may look at the menu but not edit it.
    const staff = await member(s, 'STAFF', [s.storeId]);
    await preview(s, text, staff).expect(403);
    await confirm(s, text, plan.fingerprint, { auth: staff }).expect(403);
    await http()
      .get(`${base(s.storeId)}/catalog/import/file`)
      .set(staff)
      .expect(403);
    const manager = await member(s, 'MANAGER', [s.storeId]);
    await preview(s, text, manager).expect(200);
    await http()
      .post(`${base(s.storeId)}/catalog/import/preview`)
      .send({ fileBase64: encode(text) })
      .expect(401);
    const customer = await world.customer();
    await preview(s, text, customer.auth).expect(403);

    // Another store's product id in one's own file is simply unknown.
    const foreign = await previewed(s, csv(`${theirs.id},,,,Stolen,,,,,1,`));
    expect(foreign.errors.map((e) => e.code)).toEqual(['PRODUCT_NOT_FOUND']);
    expect((await db.product.findUniqueOrThrow({ where: { id: theirs.id } })).name).toBe('Theirs');
    expect((await download(s)).content).not.toContain('Theirs');
  });

  it('takes a file of the largest size and refuses larger ones and other formats', async () => {
    const s = await shop();
    // Larger than the 100 kB every other route accepts.
    const description = 'وصف '.repeat(60).trim();
    const big = csv(
      ...Array.from({ length: 800 }, (_, i) => `,,Main,,Item ${i},,${description},,,10,`),
    );
    expect(Buffer.byteLength(big)).toBeGreaterThan(300_000);
    expect((await previewed(s, big)).creates).toHaveLength(800);
    const tooLarge = await preview(s, csv(`,,Main,,x,,${'y'.repeat(530_000)},,,1,`)).expect(400);
    expect(tooLarge.body.error.code).toBe('IMPORT_TOO_LARGE');
    await preview(s, 'x'.repeat(900_000)).expect(413);
    const workbook = await preview(s, 'PK\u0003\u0004').expect(400);
    expect(workbook.body.error.code).toBe('IMPORT_NOT_CSV');
    await http()
      .post(`${base(s.storeId)}/categories`)
      .set(s.owner)
      .send({ name: 'z'.repeat(200_000) })
      .expect(413);
  });
});
