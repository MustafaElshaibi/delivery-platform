import type { INestApplication } from '@nestjs/common';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { secondFactor } from '../helpers/merchant-mfa.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, rand } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';
import { offerStoreTypes } from '../helpers/store-types.js';

const apiRoot = resolve(import.meta.dirname, '../..');
const env = parseEnv(readFileSync(resolve(apiRoot, '../../.env.test'), 'utf8'));
const migration = (name: string) =>
  readFileSync(resolve(apiRoot, 'prisma/migrations', name, 'migration.sql'), 'utf8');

interface TypeView {
  id: string;
  code: string;
  status: string;
  version: number;
  branchCount: number;
  markets: { marketId: string; enabled: boolean; branchCount: number }[];
}

/**
 * Replays the table migration on the schema as it was, holding data, inside a transaction that is
 * rolled back: what existed keeps its values and its constraints (T-MERCHANT-007).
 */
describe('Store types migration on existing data (real PostgreSQL)', () => {
  it('keeps kinds, rules, uniqueness and immutability; enables both kinds in every market', async () => {
    const db = new pg.Client({
      connectionString: process.env.MIGRATION_DATABASE_URL ?? env.MIGRATION_DATABASE_URL,
    });
    await db.connect();
    const refused = async (sql: string) => {
      await db.query('SAVEPOINT s');
      await expect(db.query(sql)).rejects.toThrow();
      await db.query('ROLLBACK TO SAVEPOINT s');
    };
    try {
      await db.query('BEGIN');
      await db.query(`
        CREATE SCHEMA store_types_replay;
        SET LOCAL search_path TO store_types_replay;
        CREATE TYPE "InventoryMode" AS ENUM ('AVAILABILITY_ONLY', 'TRACKED');
        CREATE TYPE "StoreKind" AS ENUM ('RESTAURANT', 'GROCERY');
        CREATE TYPE "MerchantDocumentType" AS ENUM
          ('COMMERCIAL_REGISTRATION', 'OWNER_ID', 'TAX_CERTIFICATE', 'OTHER', 'ACTIVITY_LICENCE', 'FOOD_SAFETY');
        CREATE TABLE markets (id uuid PRIMARY KEY);
        CREATE TABLE stores (id int PRIMARY KEY, kind "StoreKind" NOT NULL);
        CREATE TABLE commission_rules (id int PRIMARY KEY, store_kind "StoreKind", version int NOT NULL);
        CREATE UNIQUE INDEX commission_key ON commission_rules (store_kind, version) NULLS NOT DISTINCT;
        CREATE FUNCTION commission_rule_immutable() RETURNS trigger LANGUAGE plpgsql AS
          $f$ BEGIN RAISE EXCEPTION 'immutable'; END; $f$;
        CREATE TRIGGER commission_rules_immutable BEFORE UPDATE OR DELETE ON commission_rules
          FOR EACH ROW EXECUTE FUNCTION commission_rule_immutable();
        INSERT INTO markets VALUES (gen_random_uuid()), (gen_random_uuid());
        INSERT INTO stores VALUES (1, 'RESTAURANT'), (2, 'GROCERY');
        INSERT INTO commission_rules VALUES (1, NULL, 1), (2, 'GROCERY', 1);`);

      await db.query(migration('20270124100100_store_types_table'));

      expect((await db.query('SELECT kind FROM stores ORDER BY id')).rows).toEqual([
        { kind: 'RESTAURANT' },
        { kind: 'GROCERY' },
      ]);
      expect((await db.query('SELECT store_kind FROM commission_rules ORDER BY id')).rows).toEqual([
        { store_kind: null },
        { store_kind: 'GROCERY' },
      ]);
      const enabled = await db.query(`
        SELECT t.code, count(*)::int AS markets FROM store_type_markets s
          JOIN store_types t ON t.id = s.store_type_id WHERE s.enabled GROUP BY t.code ORDER BY t.code`);
      expect(enabled.rows).toEqual([
        { code: 'GROCERY', markets: 2 },
        { code: 'RESTAURANT', markets: 2 },
      ]);
      await refused(`INSERT INTO commission_rules VALUES (3, 'GROCERY', 1)`);
      await refused(`INSERT INTO commission_rules VALUES (3, NULL, 1)`);
      await refused(`UPDATE commission_rules SET version = 9 WHERE id = 2`);
      await refused(`INSERT INTO stores VALUES (3, 'NOPE')`);
      await refused(`UPDATE store_types SET code = 'OTHER_CODE' WHERE code = 'SHOP'`);
      await refused(`DELETE FROM store_types WHERE code = 'RESTAURANT'`);
      await refused(`UPDATE store_types SET required_documents = NULL WHERE code = 'SHOP'`);
    } finally {
      await db.query('ROLLBACK');
      await db.end();
    }
  });
});

describe('Store types (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let superAdmin: Auth;
  let finance: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  const http = () => world.http();
  const admin = '/api/v1/admin/store-types';
  const point = () => ({ lat: CRATER.lat, lng: CRATER.lng, marketId: geo.marketId });

  const types = async (auth = ops): Promise<TypeView[]> =>
    (await http().get(admin).set(auth).expect(200)).body.data;
  const type = async (code: string) => (await types()).find((t) => t.code === code)!;
  const setMarket = async (auth: Auth, code: string, enabled: boolean, reason?: string) =>
    http()
      .put(`${admin}/${(await type(code)).id}/markets/${geo.marketId}`)
      .set(auth)
      .send({ enabled, ...(reason ? { reason } : {}) });
  const update = async (auth: Auth, code: string, body: object) => {
    const current = await type(code);
    return http()
      .patch(`${admin}/${current.id}`)
      .set(auth)
      .send({ expectedVersion: current.version, ...body });
  };
  const stale = async (auth: Auth) => {
    const me = await http().get('/api/v1/me').set(auth).expect(200);
    await prisma.userSession.updateMany({
      where: { userId: me.body.data.id as string },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });
  };
  const storeList = async (query: object = {}) =>
    (
      await http()
        .get('/api/v1/stores')
        .query({ ...point(), ...query })
        .expect(200)
    ).body.data as {
      id: string;
      kind: string;
      addressText: string;
      location: { lat: number; lng: number };
    }[];
  const typeList = async () =>
    (await http().get('/api/v1/store-types').query(point()).expect(200)).body.data as {
      code: string;
      nameAr: string;
      branchCount: number;
    }[];

  const newCode = () => `T_${rand()}`;
  const createType = (body: object) =>
    http()
      .post(admin)
      .set(ops)
      .send({
        name: 'Flowers',
        nameAr: 'ورود',
        icon: 'flowers',
        defaultInventoryMode: 'AVAILABILITY_ONLY',
        ...body,
      });

  /** A shop of the type with one product, open for orders. */
  async function shopOf(kind: string) {
    const shop = await world.merchantWithStore(ops, geo, { kind });
    const category = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'All' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: category.body.data.id, name: 'Bouquet', priceMinor: '120000' })
      .expect(201);
    return { ...shop, productId: product.body.data.id as string };
  }

  /** A customer with one item in the cart and an address at Crater, ready to be quoted. */
  async function basket(shop: { storeId: string; productId: string }) {
    const customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: shop.storeId, productId: shop.productId, quantity: 1 })
      .expect(201);
    const address = await http()
      .post('/api/v1/me/addresses')
      .set(customer.auth)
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
    const quote = () =>
      http()
        .post('/api/v1/checkout/quote')
        .set(customer.auth)
        .send({ addressId, paymentMethod: 'CASH' });
    const order = (quoteId: string, extra: object = {}) =>
      http()
        .post('/api/v1/orders')
        .set(customer.auth)
        .set('Idempotency-Key', orders.key())
        .send({ quoteId, addressId, paymentMethod: 'CASH', ...extra });
    return { customer, quote, order };
  }

  /** A document the merchant holds; the file itself is merchant-documents.int-spec's matter. */
  async function document(merchantId: string, type_: string, decision?: 'ACCEPTED' | 'REJECTED') {
    const row = await prisma.merchantDocument.create({
      data: {
        merchantId,
        fileId: crypto.randomUUID(),
        type: type_ as 'OWNER_ID',
        uploadedById: crypto.randomUUID(),
      },
    });
    if (decision) {
      await http()
        .post(`/api/v1/admin/merchants/${merchantId}/documents/${row.id}/review`)
        .set(ops)
        .send({ decision, reason: 'checked in test' })
        .expect(200);
    }
    return row.id;
  }
  const withdraw = (merchantId: string, documentId: string) =>
    http()
      .post(`/api/v1/admin/merchants/${merchantId}/documents/${documentId}/withdrawal`)
      .set(ops)
      .send({ reason: 'licence expired' });
  const open = (shop: { storeId: string; owner: Auth }, status: 'ACTIVE' | 'PAUSED') =>
    http().post(`/api/v1/merchant/stores/${shop.storeId}/status`).set(shop.owner).send({ status });

  const newMerchant = async () =>
    (
      await http()
        .post('/api/v1/admin/merchants')
        .set(ops)
        .send({ name: `Licensed ${rand()}`, marketId: geo.marketId })
        .expect(201)
    ).body.data.id as string;

  /** A branch with coverage, hours and a signed-in owner; still paused. */
  async function branchWithOwner(merchantId: string, kind: string) {
    const store = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(ops)
      .send({
        name: 'Licensed branch',
        kind,
        cityId: geo.cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    await http()
      .put(`/api/v1/admin/stores/${store.body.data.id}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE', reason: 'test' })
      .expect(200);
    const email = `licensed-${rand()}@example.test`;
    const invitation = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
      .set(ops)
      .send({ email, role: 'OWNER', allBranches: true })
      .expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({
        token: invitation.body.data.token,
        password: 'integration long passphrase',
        displayName: 'Owner',
      })
      .expect(200);
    const record = await prisma.merchant.findUniqueOrThrow({ where: { id: merchantId } });
    if (record.status !== 'ACTIVE') {
      await http()
        .post(`/api/v1/admin/merchants/${merchantId}/status`)
        .set(ops)
        .send({ status: 'ACTIVE', reason: 'approved' })
        .expect(200);
    }
    const login = await http()
      .post('/api/v1/auth/login')
      .send({
        identifier: email,
        password: 'integration long passphrase',
        clientType: 'MERCHANT_WEB',
      })
      .expect(200);
    const shop = {
      merchantId,
      storeId: store.body.data.id as string,
      owner: await secondFactor(app, email, login.body.data),
    };
    await http()
      .put(`/api/v1/merchant/stores/${shop.storeId}/hours`)
      .set(shop.owner)
      .send({
        intervals: Array.from({ length: 7 }, (_, dayOfWeek) => ({
          dayOfWeek,
          opens: '00:00',
          closes: '24:00',
        })),
      })
      .expect(200);
    return shop;
  }

  const branchStatus = async (storeId: string) =>
    (await prisma.store.findUniqueOrThrow({ where: { id: storeId } })).status;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    superAdmin = await world.superAdmin();
    finance = await world.staff('FINANCE');
    ({ geo } = await orders.pricedShop(ops));
  });

  afterAll(async () => {
    await app.close();
  });

  it('seeds the types with their behaviour; a new market offers none by itself', async () => {
    const rows = await prisma.storeType.findMany({
      where: {
        code: {
          in: [
            'RESTAURANT',
            'GROCERY',
            'SUPERMARKET',
            'SHOP',
            'BAKERY',
            'HOME_KITCHEN',
            'PHARMACY',
          ],
        },
      },
      orderBy: { sortOrder: 'asc' },
      select: {
        code: true,
        defaultInventoryMode: true,
        asksMissingItems: true,
        hidesAddress: true,
        regulated: true,
        requiredDocuments: true,
      },
    });
    const flags = rows.map((r) => [
      r.code,
      r.defaultInventoryMode,
      r.asksMissingItems,
      r.hidesAddress,
      r.regulated,
      r.requiredDocuments.join(),
    ]);
    expect(flags).toEqual([
      ['RESTAURANT', 'AVAILABILITY_ONLY', false, false, false, ''],
      ['GROCERY', 'TRACKED', true, false, false, ''],
      ['SUPERMARKET', 'TRACKED', true, false, false, ''],
      ['SHOP', 'TRACKED', false, false, false, ''],
      ['BAKERY', 'AVAILABILITY_ONLY', false, false, false, ''],
      ['HOME_KITCHEN', 'AVAILABILITY_ONLY', false, true, false, 'OWNER_ID,FOOD_SAFETY'],
      ['PHARMACY', 'TRACKED', false, false, true, 'COMMERCIAL_REGISTRATION,ACTIVITY_LICENCE'],
    ]);
    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({
        code: `st-${rand()}`,
        name: 'Fresh',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    expect(
      await prisma.storeTypeMarket.count({ where: { marketId: market.body.data.id as string } }),
    ).toBe(0);
  });

  it('a brand-new type: created, offered, sold from with its own category commission', async () => {
    const code = newCode();
    const created = await createType({ code, asksMissingItems: true }).expect(201);
    expect(created.body.data).toMatchObject({ code, version: 0, branchCount: 0 });
    await createType({ code }).expect(409);
    await createType({ code: 'lower' }).expect(400);
    await createType({ code: newCode(), icon: 'rocket' }).expect(400);

    // Not offered in the market yet: no branch of it.
    const merchant = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `M ${rand()}`, marketId: geo.marketId })
      .expect(201);
    const early = await http()
      .post(`/api/v1/admin/merchants/${merchant.body.data.id}/stores`)
      .set(ops)
      .send({
        name: 'Early',
        kind: code,
        cityId: geo.cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      });
    expect([early.status, early.body.error.code]).toEqual([422, 'STORE_TYPE_NOT_AVAILABLE']);

    await (
      await setMarket(ops, code, true)
    ).body;
    const shop = await shopOf(code);
    const view = await http()
      .get(`/api/v1/merchant/stores/${shop.storeId}`)
      .set(shop.owner)
      .expect(200);
    expect(view.body.data).toMatchObject({
      kind: code,
      type: { code, name: 'Flowers', nameAr: 'ورود', icon: 'flowers' },
      inventoryMode: 'AVAILABILITY_ONLY',
    });

    // Finance sets a category rate for it.
    const rule = await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'CATEGORY',
        scopeId: geo.marketId,
        storeKind: code,
        strategy: 'PERCENTAGE',
        rateBps: 700,
        fixture: true,
      })
      .expect(201);
    expect(rule.body.data.storeKind).toBe(code);
    for (const storeKind of ['NO_SUCH_TYPE', 'PHARMACY']) {
      await http()
        .post('/api/v1/admin/pricing/commission-rules')
        .set(finance)
        .send({
          scope: 'CATEGORY',
          scopeId: geo.marketId,
          storeKind,
          strategy: 'PERCENTAGE',
          rateBps: 700,
          fixture: true,
        })
        .expect(400);
    }

    expect(await storeList({ type: code })).toEqual([
      expect.objectContaining({ id: shop.storeId, kind: code }),
    ]);
    expect(await storeList({ type: 'NO_SUCH_TYPE' })).toEqual([]);
    expect(await typeList()).toContainEqual(
      expect.objectContaining({ code, nameAr: 'ورود', branchCount: 1 }),
    );

    const b = await basket(shop);
    const quote = await b.quote().expect(201);
    // The type asks for the missing-items choice, as groceries do (D-015).
    const without = await b.order(quote.body.data.quoteId as string);
    expect([without.status, without.body.error.code]).toEqual([
      400,
      'MISSING_ITEMS_POLICY_REQUIRED',
    ]);
    const placed = await b
      .order(quote.body.data.quoteId as string, { missingItemsPolicy: 'ASK_ME' })
      .expect(201);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.body.data.id } });
    expect([order.missingItemsPolicy, order.commissionRateBps]).toEqual(['ASK_ME', 700]);

    // A later change of the flags never touches the placed order.
    await (
      await update(ops, code, { asksMissingItems: false })
    ).body;
    expect(await prisma.order.findUniqueOrThrow({ where: { id: order.id } })).toMatchObject({
      missingItemsPolicy: 'ASK_ME',
      commissionRateBps: 700,
    });

    // Withdrawn from the market: not listed, not quotable; the placed order goes on.
    const next = await basket(shop);
    const before = await next.quote().expect(201);
    expect((await setMarket(ops, code, false)).status).toBe(200);
    expect(await storeList({ type: code })).toEqual([]);
    expect((await typeList()).map((t) => t.code)).not.toContain(code);
    await http().get(`/api/v1/stores/${shop.storeId}`).expect(404);
    await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(404);
    const refused = await next.quote();
    expect([refused.status, refused.body.error.code]).toEqual([422, 'STORE_UNAVAILABLE']);
    expect((await next.order(before.body.data.quoteId as string)).body.error.code).toBe(
      'STORE_UNAVAILABLE',
    );
    await orders.merchant(shop.owner, order.id, 'accept').expect(200);
    expect((await open(shop, 'PAUSED')).status).toBe(200);
    expect((await open(shop, 'ACTIVE')).body.error.code).toBe('STORE_TYPE_NOT_AVAILABLE');

    const listed = await type(code);
    expect(listed.branchCount).toBe(1);
    expect(listed.markets.find((m) => m.marketId === geo.marketId)).toMatchObject({
      enabled: false,
      branchCount: 1,
    });
    // A type in use is deactivated only with a reason.
    expect((await update(ops, code, { status: 'INACTIVE' })).status).toBe(400);
    expect((await update(ops, code, { status: 'INACTIVE', reason: 'no longer sold' })).status).toBe(
      200,
    );
    const actions = await prisma.auditLog.findMany({
      where: { resourceType: 'store_type', resourceId: listed.id },
      select: { action: true },
    });
    expect(actions.map((a) => a.action).sort()).toEqual([
      'store_type.created',
      'store_type.market_disabled',
      'store_type.market_enabled',
      'store_type.updated',
      'store_type.updated',
    ]);
  });

  it('refuses a stale version and lets only one of two writers win', async () => {
    const code = newCode();
    const created = (await createType({ code }).expect(201)).body.data as TypeView;
    const patch = (name: string) =>
      http().patch(`${admin}/${created.id}`).set(ops).send({ expectedVersion: 0, name });
    const both = await Promise.all([patch('One'), patch('Two')]);
    expect(both.map((r) => r.status).sort()).toEqual([200, 409]);
    expect(both.find((r) => r.status === 409)!.body.error.code).toBe('STORE_TYPE_VERSION_CONFLICT');
    await patch('Three').expect(409);
    await http().patch(`${admin}/${created.id}`).set(ops).send({ expectedVersion: 1 }).expect(400);
    await http()
      .patch(`${admin}/${created.id}`)
      .set(ops)
      .send({ expectedVersion: 1, code: 'RENAMED' })
      .expect(400);
    await http()
      .patch(`${admin}/${created.id}`)
      .set(ops)
      .send({ expectedVersion: 1, name: null })
      .expect(400);
  });

  it('keeps regulated types behind markets.activate, step-up and a reason', async () => {
    const code = newCode();
    await createType({ code, regulated: true, requiredDocuments: ['ACTIVITY_LICENCE'] }).expect(
      201,
    );
    const operations = await setMarket(ops, code, true, 'approval 1');
    expect([operations.status, operations.body.error.code]).toEqual([
      403,
      'ACTIVATION_NOT_PERMITTED',
    ]);
    expect((await setMarket(superAdmin, code, true)).status).toBe(400); // no reason
    expect((await setMarket(finance, code, true, 'approval 1')).status).toBe(403);
    const late = await world.staff('SUPER_ADMIN');
    await stale(late);
    const old = await setMarket(late, code, true, 'approval 1');
    expect([old.status, old.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
    expect((await setMarket(superAdmin, code, true, 'approval 1')).status).toBe(200);
    // Withdrawing is the safe direction: Operations may.
    expect((await setMarket(ops, code, false)).status).toBe(200);

    for (const body of [{ regulated: false }, { requiredDocuments: [] }]) {
      expect((await update(ops, code, { ...body, reason: 'why' })).body.error.code).toBe(
        'ACTIVATION_NOT_PERMITTED',
      );
      expect((await update(superAdmin, code, body)).status).toBe(400);
      expect((await update(late, code, { ...body, reason: 'why' })).body.error.code).toBe(
        'RECENT_AUTH_REQUIRED',
      );
    }
    expect(
      (await update(superAdmin, code, { regulated: false, reason: 'reclassified' })).status,
    ).toBe(200);
  });

  it('opens a branch only with accepted documents; a withdrawn one stops new orders', async () => {
    const code = newCode();
    await createType({
      code,
      regulated: true,
      requiredDocuments: ['COMMERCIAL_REGISTRATION', 'ACTIVITY_LICENCE'],
    }).expect(201);
    expect((await setMarket(superAdmin, code, true, 'approval 2')).status).toBe(200);
    const merchantId = await newMerchant();
    const registration = await document(merchantId, 'COMMERCIAL_REGISTRATION', 'ACCEPTED');
    const licence = await document(merchantId, 'ACTIVITY_LICENCE');
    const shop = await branchWithOwner(merchantId, code);

    const refused = await open(shop, 'ACTIVE');
    expect([refused.status, refused.body.error.code]).toEqual([422, 'STORE_DOCUMENTS_REQUIRED']);
    expect(refused.body.error.details).toEqual([
      { field: 'requiredDocuments', issue: 'ACTIVITY_LICENCE' },
    ]);
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/documents/${licence}/review`)
      .set(ops)
      .send({ decision: 'ACCEPTED', reason: 'valid' })
      .expect(200);
    expect((await open(shop, 'ACTIVE')).status).toBe(200);

    const category = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'All' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: category.body.data.id, name: 'Item', priceMinor: '120000' })
      .expect(201);
    const b = await basket({ ...shop, productId: product.body.data.id as string });
    const quote = await b.quote().expect(201);

    const withdrawn = await withdraw(merchantId, registration);
    expect([withdrawn.status, withdrawn.body.data.pausedBranches]).toEqual([200, 1]);
    expect(await branchStatus(shop.storeId)).toBe('PAUSED');
    expect((await open(shop, 'ACTIVE')).body.error.code).toBe('STORE_DOCUMENTS_REQUIRED');
    // The second line: even an open branch of a regulated type takes no order.
    await prisma.store.update({ where: { id: shop.storeId }, data: { status: 'ACTIVE' } });
    expect((await withdraw(merchantId, registration)).body.error.code).toBe(
      'DOCUMENT_NOT_ACCEPTED',
    );
    expect((await b.quote()).body.error.code).toBe('STORE_UNAVAILABLE');
    expect((await b.order(quote.body.data.quoteId as string)).body.error.code).toBe(
      'STORE_UNAVAILABLE',
    );
    // A later accepted document of the type restores it.
    await document(merchantId, 'COMMERCIAL_REGISTRATION', 'ACCEPTED');
    await b.quote().expect(201);
    // The database still refuses every other change of a reviewed document.
    await expect(
      prisma.merchantDocument.update({
        where: { id: registration },
        data: { status: 'ACCEPTED' },
      }),
    ).rejects.toThrow();
  });

  it('pauses the open branches that need a withdrawn document, whether regulated or not', async () => {
    const code = newCode();
    const other = newCode();
    await createType({ code, requiredDocuments: ['FOOD_SAFETY'] }).expect(201);
    await createType({ code: other }).expect(201);
    expect((await setMarket(ops, code, true)).status).toBe(200);
    expect((await setMarket(ops, other, true)).status).toBe(200);
    const merchantId = await newMerchant();
    const first = await document(merchantId, 'FOOD_SAFETY', 'ACCEPTED');
    const second = await document(merchantId, 'FOOD_SAFETY', 'ACCEPTED');
    const kitchen = await branchWithOwner(merchantId, code);
    const unaffected = await branchWithOwner(merchantId, other);
    expect((await open(kitchen, 'ACTIVE')).body).toMatchObject({ success: true });
    expect((await open(unaffected, 'ACTIVE')).status).toBe(200);
    const before = await prisma.store.findUniqueOrThrow({ where: { id: kitchen.storeId } });

    // Another accepted document of the type remains: nothing changes.
    expect((await withdraw(merchantId, first)).body.data.pausedBranches).toBe(0);
    expect(await branchStatus(kitchen.storeId)).toBe('ACTIVE');

    expect((await withdraw(merchantId, second)).body.data.pausedBranches).toBe(1);
    const after = await prisma.store.findUniqueOrThrow({ where: { id: kitchen.storeId } });
    expect([after.status, after.version]).toEqual(['PAUSED', before.version + 1]);
    expect(await branchStatus(unaffected.storeId)).toBe('ACTIVE');
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { resourceId: kitchen.storeId, action: 'merchant.store_status_changed' },
      orderBy: { occurredAt: 'desc' },
    });
    expect(audit.metadata).toMatchObject({
      status: 'PAUSED',
      reason: 'required_document_withdrawn',
      documentId: second,
    });
    expect((await open(kitchen, 'ACTIVE')).body.error.code).toBe('STORE_DOCUMENTS_REQUIRED');
    await document(merchantId, 'FOOD_SAFETY', 'ACCEPTED');
    expect((await open(kitchen, 'ACTIVE')).status).toBe(200);
  });

  it('never leaves a branch open that is opened while its document is withdrawn', async () => {
    const code = newCode();
    await createType({ code, requiredDocuments: ['FOOD_SAFETY'] }).expect(201);
    expect((await setMarket(ops, code, true)).status).toBe(200);
    const merchantId = await newMerchant();
    let accepted = await document(merchantId, 'FOOD_SAFETY', 'ACCEPTED');
    const shop = await branchWithOwner(merchantId, code);

    // Both paths take the merchant row: while it is held, neither may finish.
    let openDone = false;
    let pending: Promise<{ body: { error?: { code: string } } }> | undefined;
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM merchants WHERE id = ${merchantId}::uuid FOR NO KEY UPDATE`;
        pending = open(shop, 'ACTIVE').then((res) => {
          openDone = true;
          return res;
        });
        await new Promise((r) => setTimeout(r, 500));
        expect(openDone).toBe(false);
        await tx.merchantDocument.update({ where: { id: accepted }, data: { status: 'REJECTED' } });
      },
      { timeout: 10_000 },
    );
    expect((await pending!).body.error?.code).toBe('STORE_DOCUMENTS_REQUIRED');

    for (let round = 0; round < 5; round++) {
      accepted = await document(merchantId, 'FOOD_SAFETY', 'ACCEPTED');
      expect((await open(shop, 'PAUSED')).status).toBe(200);
      const [, withdrawn] = await Promise.all([
        open(shop, 'ACTIVE'),
        withdraw(merchantId, accepted),
      ]);
      expect(withdrawn.status).toBe(200);
      expect(await branchStatus(shop.storeId)).toBe('PAUSED');
    }
  });

  it('showing a hidden address again needs step-up and a reason once branches exist', async () => {
    const unused = newCode();
    const used = newCode();
    await createType({ code: unused, hidesAddress: true }).expect(201);
    await createType({ code: used, hidesAddress: true }).expect(201);
    expect((await setMarket(ops, used, true)).status).toBe(200);
    await world.merchantWithStore(ops, geo, { kind: used });
    const person = await world.staff('OPS_ADMIN');
    await stale(person);

    expect((await update(person, unused, { hidesAddress: false })).status).toBe(200);
    const old = await update(person, used, { hidesAddress: false, reason: 'owner asked' });
    expect([old.status, old.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
    // Operations without markets.activate may do it with a recent sign-in.
    expect((await update(ops, used, { hidesAddress: false })).status).toBe(400);
    expect((await update(ops, used, { hidesAddress: false, reason: 'owner asked' })).status).toBe(
      200,
    );
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { resourceId: (await type(used)).id, action: 'store_type.updated' },
    });
    expect(audit.metadata).toMatchObject({ changed: ['hidesAddress'], reason: 'owner asked' });
  });

  it('hides a home kitchen address from customers, never from couriers, owner or staff', async () => {
    const code = newCode();
    await createType({ code, hidesAddress: true, icon: 'home_kitchen' }).expect(201);
    expect((await setMarket(ops, code, true)).status).toBe(200);
    const shop = await shopOf(code);
    const exact = { lat: 12.779712, lng: 45.036749 };
    const secret = 'Crater, the Saeed family house';
    await prisma.store.update({
      where: { id: shop.storeId },
      data: { addressText: secret, latitude: exact.lat, longitude: exact.lng },
    });
    const coarse = { lat: 12.78, lng: 45.04 };

    const courier = await world.courier(ops, geo.cityId, {
      online: true,
      location: exact,
    });
    const b = await basket(shop);
    const quote = await b.quote().expect(201);
    const placed = await b.order(quote.body.data.quoteId as string).expect(201);
    const orderId = placed.body.data.id as string;
    await orders.merchant(shop.owner, orderId, 'accept').expect(200);

    const listed = (await storeList({ type: code }))[0]!;
    expect([listed.addressText, listed.location]).toEqual(['', coarse]);
    const detail = await http().get(`/api/v1/stores/${shop.storeId}`).expect(200);
    expect(detail.body.data).toMatchObject({ addressText: '', location: coarse });
    const tracking = await http()
      .get(`/api/v1/orders/${orderId}/tracking`)
      .set(b.customer.auth)
      .expect(200);
    expect(tracking.body.data.store).toEqual(coarse);

    const paths = [
      '/api/v1/orders',
      `/api/v1/orders/${orderId}`,
      `/api/v1/orders/${orderId}/tracking`,
      '/api/v1/cart',
      `/api/v1/stores?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${geo.marketId}`,
      `/api/v1/stores/${shop.storeId}`,
      `/api/v1/stores/${shop.storeId}/products`,
      `/api/v1/stores/${shop.storeId}/reviews`,
      `/api/v1/store-types?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${geo.marketId}`,
    ];
    for (const path of paths) {
      const text = JSON.stringify((await http().get(path).set(b.customer.auth).expect(200)).body);
      expect([path, text.includes('Saeed family'), text.includes('12.779712')]).toEqual([
        path,
        false,
        false,
      ]);
    }
    expect(JSON.stringify([quote.body, placed.body])).not.toContain('12.779712');

    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const offers = await http().get('/api/v1/courier/offers/current').set(courier.auth).expect(200);
    expect(JSON.stringify(offers.body)).toContain('12.779712');
    const owner = await http()
      .get(`/api/v1/merchant/stores/${shop.storeId}`)
      .set(shop.owner)
      .expect(200);
    expect(owner.body.data).toMatchObject({ addressText: secret, location: exact });
    const staff = await http()
      .get(`/api/v1/admin/merchants/${shop.merchantId}`)
      .set(ops)
      .expect(200);
    expect(staff.body.data.stores[0]).toMatchObject({ addressText: secret, location: exact });
  });

  it('only store_types.manage reaches the admin routes', async () => {
    const customer = await world.customer();
    await http().get(admin).expect(401);
    await http().get(admin).set(customer.auth).expect(403);
    await http().get(admin).set(finance).expect(403);
    // A super admin holds it too; the helper is what other suites use.
    await offerStoreTypes(app, superAdmin, geo.marketId);
  });
});
