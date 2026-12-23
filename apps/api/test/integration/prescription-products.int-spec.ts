import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CheckoutService } from '../../src/modules/ordering/application/checkout.service.js';
import { QuoteService } from '../../src/modules/pricing/pricing.public.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

/**
 * T-CATALOG-005 (D-069): a product that needs a prescription is listed but never ordered, whatever
 * the client sends. Only platform staff clear the mark.
 */
describe('Products that need a prescription (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let marketId: string;
  let cityId: string;
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let other: { merchantId: string; storeId: string; owner: Auth };
  let categoryId: string;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  const create = async (name: string, extra: Record<string, unknown> = {}) =>
    (
      await http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
        .set(shop.owner)
        .send({ categoryId, name, priceMinor: '90000', ...extra })
        .expect(201)
    ).body.data as { id: string; requiresPrescription: boolean };
  const edit = (auth: Auth, storeId: string, productId: string, body: Record<string, unknown>) =>
    http().patch(`/api/v1/merchant/stores/${storeId}/products/${productId}`).set(auth).send(body);
  const mark = (productId: string) =>
    edit(shop.owner, shop.storeId, productId, { requiresPrescription: true }).expect(200);
  const clear = (auth: Auth, storeId: string, productId: string, body: Record<string, unknown>) =>
    http()
      .post(`/api/v1/admin/stores/${storeId}/products/${productId}/prescription-clearance`)
      .set(auth)
      .send(body);
  const add = (auth: Auth, productId: string) =>
    http()
      .post('/api/v1/cart/items')
      .set(auth)
      .send({ storeId: shop.storeId, productId, quantity: 1 });

  async function buyer() {
    const customer = await world.customer();
    const addressId = (
      await http()
        .post('/api/v1/me/addresses')
        .set(customer.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location: CRATER,
          marketId,
        })
        .expect(201)
    ).body.data.id as string;
    return { ...customer, addressId };
  }
  const quote = (b: { auth: Auth; addressId: string }) =>
    http()
      .post('/api/v1/checkout/quote')
      .set(b.auth)
      .send({ addressId: b.addressId, paymentMethod: 'CASH' });
  const order = (b: { auth: Auth; addressId: string }, quoteId: string) =>
    http().post('/api/v1/orders').set(b.auth).set('Idempotency-Key', key()).send({
      quoteId,
      addressId: b.addressId,
      paymentMethod: 'CASH',
      missingItemsPolicy: 'REMOVE_AND_CONTINUE',
    });
  const refused = (productId: string, name: string) => ({
    code: 'PRESCRIPTION_REQUIRED',
    details: [{ field: productId, issue: name }],
  });
  /** A customer with `productIds` in the cart and a fresh quote. */
  async function quoted(...productIds: string[]) {
    const b = await buyer();
    for (const id of productIds) await add(b.auth, id).expect(201);
    const quoteId = (await quote(b).expect(201)).body.data.quoteId as string;
    return { ...b, quoteId };
  }

  beforeAll(async () => {
    app = await createTestApp();
    db = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    const geo = await world.geography(ops);
    marketId = geo.marketId;
    cityId = geo.cityId;
    // The rule covers every store type, not only pharmacies; GROCERY also reserves stock.
    shop = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    other = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    categoryId = (
      await http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
        .set(shop.owner)
        .send({ name: 'Shelf' })
        .expect(201)
    ).body.data.id as string;
  });

  afterAll(async () => {
    await app.close();
  });

  async function stocked(name: string, extra: Record<string, unknown> = {}) {
    const product = await create(name, extra);
    const rows = await http()
      .get(`/api/v1/merchant/stores/${shop.storeId}/inventory`)
      .set(shop.owner)
      .expect(200);
    const item = (rows.body.data as { itemId: string; productId: string }[]).find(
      (r) => r.productId === product.id,
    )!;
    await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/inventory/${item.itemId}/adjust`)
      .set(shop.owner)
      .send({ onHand: 100, reason: 'test stock' })
      .expect(201);
    return product;
  }

  it('is off by default, can be set on create or later, and the public catalogue shows it', async () => {
    const plain = await stocked('Bandage');
    const marked = await stocked('Antibiotic', { requiresPrescription: true });
    expect(plain.requiresPrescription).toBe(false);
    expect(marked.requiresPrescription).toBe(true);
    const later = await stocked('Painkiller');
    expect((await mark(later.id)).body.data.requiresPrescription).toBe(true);

    const list = await http().get(`/api/v1/stores/${shop.storeId}/products`).expect(200);
    const flags = new Map(
      (list.body.data as { id: string; requiresPrescription: boolean }[]).map((p) => [
        p.id,
        p.requiresPrescription,
      ]),
    );
    expect([flags.get(plain.id), flags.get(marked.id), flags.get(later.id)]).toEqual([
      false,
      true,
      true,
    ]);
    const single = await http().get(`/api/v1/products/${marked.id}`).expect(200);
    expect(single.body.data.requiresPrescription).toBe(true);
  });

  it('refuses adding it to a cart, raising its quantity, quoting and ordering', async () => {
    const plain = await stocked('Soap');
    const marked = await stocked('Insulin', { requiresPrescription: true });
    const b = await buyer();
    const rejected = await add(b.auth, marked.id).expect(422);
    expect(rejected.body.error).toMatchObject(refused(marked.id, 'Insulin'));
    expect((await http().get('/api/v1/cart').set(b.auth).expect(200)).body.data.items).toEqual([]);

    // Marked after it was put in the cart: the cart names the line, nothing goes further.
    const later = await stocked('Syrup');
    await add(b.auth, plain.id).expect(201);
    const cart = await add(b.auth, later.id).expect(201);
    const itemId = (cart.body.data.items as { id: string; productId: string }[]).find(
      (i) => i.productId === later.id,
    )!.id;
    await mark(later.id);
    const view = await http().get('/api/v1/cart').set(b.auth).expect(200);
    expect(view.body.data.items).toContainEqual(
      expect.objectContaining({
        productId: later.id,
        productName: 'Syrup',
        available: false,
        unavailableReason: 'PRESCRIPTION_REQUIRED',
      }),
    );
    const raise = await http()
      .patch(`/api/v1/cart/items/${itemId}`)
      .set(b.auth)
      .send({ quantity: 3 })
      .expect(422);
    expect(raise.body.error.code).toBe('PRESCRIPTION_REQUIRED');
    const q = await quote(b).expect(422);
    expect(q.body.error).toMatchObject(refused(later.id, 'Syrup'));

    // Removing the named line is enough to carry on.
    await http().delete(`/api/v1/cart/items/${itemId}`).set(b.auth).expect(200);
    await quote(b).expect(201);
  });

  it('refuses an order whose product was marked after the quote', async () => {
    const product = await stocked('Drops');
    const b = await quoted(product.id);
    await mark(product.id);
    const res = await order(b, b.quoteId).expect(422);
    expect(res.body.error).toMatchObject(refused(product.id, 'Drops'));
    expect(await db.order.count({ where: { customerId: b.userId } })).toBe(0);
  });

  it('waits for a mark that is being committed, then refuses the order', async () => {
    const product = await stocked('Inhaler');
    const b = await quoted(product.id);
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let written!: () => void;
    const updated = new Promise<void>((resolve) => (written = resolve));
    const marking = db.$transaction(
      async (tx) => {
        await tx.product.update({
          where: { id: product.id },
          data: { requiresPrescription: true },
        });
        written();
        await gate;
      },
      { timeout: 15_000 },
    );
    await updated;
    let answered = false;
    const placing = order(b, b.quoteId).then((res) => {
      answered = true;
      return res;
    });
    await new Promise((resolve) => setTimeout(resolve, 600));
    expect(answered).toBe(false);
    release();
    await marking;
    const res = await placing;
    expect(res.status).toBe(422);
    expect(res.body.error.code).toBe('PRESCRIPTION_REQUIRED');
  });

  /** A second connection editing the product, giving up if a lock is held on it. */
  const editNow = (productId: string) =>
    db.$transaction(async (second) => {
      await second.$executeRaw`SET LOCAL lock_timeout = '300ms'`;
      await second.product.update({
        where: { id: productId },
        data: { requiresPrescription: true },
      });
    });
  const requestOf = (tx: TransactionClient, b: { userId: string; addressId: string }) =>
    app
      .get(CheckoutService)
      .request(tx, b.userId, { addressId: b.addressId, paymentMethod: 'CASH' });

  it('holds the product against a mark while an order is being created', async () => {
    const product = await stocked('Patch');
    const b = await quoted(product.id);
    await db.$transaction(async (tx) => {
      await app.get(QuoteService).confirm(tx, b.quoteId, await requestOf(tx, b));
      await expect(editNow(product.id)).rejects.toThrow(/lock timeout|55P03/);
    });
  });

  it('takes no lock for a quote or a cart read', async () => {
    const product = await stocked('Lozenges');
    const b = await quoted(product.id);
    // Pricing as a quote does holds nothing: the edit goes through while it is still open.
    await db.$transaction(async (tx) => {
      await app.get(QuoteService).price(tx, await requestOf(tx, b));
      await editNow(product.id);
    });
    await clear(ops, shop.storeId, product.id, { reason: 'test reset' }).expect(200);
    // And neither waits for an edit that is not committed yet (a share lock would).
    await db.$transaction(
      async (tx) => {
        await tx.product.update({ where: { id: product.id }, data: { priceMinor: 95_000n } });
        await http().get('/api/v1/cart').set(b.auth).timeout(5_000).expect(200);
        await quote(b).timeout(5_000).expect(201);
      },
      { timeout: 15_000 },
    );
  });

  it('never ends with an order placed after the mark, under concurrent marking', async () => {
    const product = await stocked('Capsules');
    const buyers = [await quoted(product.id), await quoted(product.id), await quoted(product.id)];
    const [marking, ...results] = await Promise.all([
      edit(shop.owner, shop.storeId, product.id, { requiresPrescription: true }),
      ...buyers.map((b) => order(b, b.quoteId)),
    ]);
    expect(marking!.status).toBe(200);
    for (const res of results) {
      expect([201, 422]).toContain(res!.status);
      if (res!.status === 422) expect(res!.body.error.code).toBe('PRESCRIPTION_REQUIRED');
    }
    const after = await quoted((await stocked('Gauze')).id);
    await add(after.auth, product.id).expect(422);
  });

  it('the database refuses an order line for a marked product', async () => {
    const plain = await stocked('Cotton');
    const b = await quoted(plain.id);
    const id = (await order(b, b.quoteId).expect(201)).body.data.id as string;
    const marked = await stocked('Sedative', { requiresPrescription: true });
    await expect(
      db.orderItem.create({
        data: {
          orderId: id,
          position: 9,
          productId: marked.id,
          productName: 'Sedative',
          quantity: 1,
          unitPriceMinor: 1n,
          lineTotalMinor: 1n,
        },
      }),
    ).rejects.toThrow(/needs a prescription/);
  });

  it('leaves placed orders alone; an amendment only removes lines, never adds the product back', async () => {
    const kept = await stocked('Rice');
    const later = await stocked('Ointment');
    const b = await quoted(kept.id, later.id);
    const placed = await order(b, b.quoteId).expect(201);
    const id = placed.body.data.id as string;
    await mark(later.id);
    const unchanged = await http().get(`/api/v1/orders/${id}`).set(b.auth).expect(200);
    expect(unchanged.body.data.items).toHaveLength(2);
    expect(unchanged.body.data.status).toBe('PLACED');

    const keptLine = await db.orderItem.findFirstOrThrow({
      where: { orderId: id, productId: kept.id },
    });
    await http()
      .post(`/api/v1/merchant/orders/${id}/unavailable-items`)
      .set(shop.owner)
      .set('Idempotency-Key', key())
      .send({
        expectedStatus: 'PLACED',
        items: [{ orderItemId: keptLine.id, unavailableQuantity: 1 }],
      })
      .expect(200);
    expect(await db.orderItem.count({ where: { orderId: id } })).toBe(2);
    await http()
      .post(`/api/v1/merchant/orders/${id}/accept`)
      .set(shop.owner)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' })
      .expect(200);
  });

  it('a merchant can never clear the mark, and cannot touch another branch', async () => {
    const marked = await stocked('Morphine', { requiresPrescription: true });
    const off = await edit(shop.owner, shop.storeId, marked.id, {
      requiresPrescription: false,
      name: 'Harmless sweets',
    }).expect(403);
    expect(off.body.error.code).toBe('PRESCRIPTION_CLEAR_STAFF_ONLY');
    const row = await db.product.findUniqueOrThrow({ where: { id: marked.id } });
    expect([row.requiresPrescription, row.name]).toEqual([true, 'Morphine']);
    // An edit that says nothing about the mark keeps it.
    expect(
      (await edit(shop.owner, shop.storeId, marked.id, { priceMinor: '91000' }).expect(200)).body
        .data.requiresPrescription,
    ).toBe(true);
    // Sending false for an unmarked product is not a change.
    const plain = await stocked('Toothpaste');
    await edit(shop.owner, shop.storeId, plain.id, { requiresPrescription: false }).expect(200);

    for (const body of [{ requiresPrescription: true }, { requiresPrescription: false }]) {
      await edit(other.owner, shop.storeId, marked.id, body).expect(404);
      await edit(other.owner, other.storeId, marked.id, body).expect(404);
    }
    await clear(shop.owner, shop.storeId, marked.id, { reason: 'let me sell it' }).expect(403);
    await http().get(`/api/v1/admin/stores/${shop.storeId}/products`).set(shop.owner).expect(403);
    for (const role of ['SUPPORT', 'FINANCE'] as const) {
      await clear(await world.staff(role), shop.storeId, marked.id, {
        reason: 'not my job',
      }).expect(403);
    }
    expect(
      (await db.product.findUniqueOrThrow({ where: { id: marked.id } })).requiresPrescription,
    ).toBe(true);
  });

  it('staff clear it with a reason, once, on the audit trail; then it can be ordered', async () => {
    const marked = await stocked('Vitamins', { requiresPrescription: true });
    await clear(ops, shop.storeId, marked.id, {}).expect(400);
    await clear(ops, shop.storeId, marked.id, { reason: '   ' }).expect(400);
    await clear(ops, other.storeId, marked.id, { reason: 'wrong branch' }).expect(404);
    await clear(ops, shop.storeId, marked.id, { reason: 'marked by mistake' }).expect(200);
    const again = await clear(ops, shop.storeId, marked.id, { reason: 'again' }).expect(409);
    expect(again.body.error.code).toBe('PRESCRIPTION_NOT_MARKED');
    const audit = await db.auditLog.findMany({
      where: { action: 'catalog.prescription_cleared', resourceId: marked.id },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.metadata).toMatchObject({
      storeId: shop.storeId,
      reason: 'marked by mistake',
    });
    const b = await quoted(marked.id);
    await order(b, b.quoteId).expect(201);
  });
  it('staff review every product of a branch that is not open yet, in pages, with filters', async () => {
    const m = await http()
      .post(`/api/v1/admin/merchants/${shop.merchantId}/stores`)
      .set(ops)
      .send({
        name: 'Not open yet',
        kind: 'GROCERY',
        cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: CRATER,
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 15,
      })
      .expect(201);
    const storeId = m.body.data.id as string;
    expect(m.body.data.status).toBe('PAUSED');
    const category = (
      await http()
        .post(`/api/v1/merchant/stores/${storeId}/categories`)
        .set(shop.owner)
        .send({ name: 'Cabinet', nameAr: 'خزانة' })
        .expect(201)
    ).body.data.id as string;
    const make = async (name: string, extra: Record<string, unknown> = {}) =>
      (
        await http()
          .post(`/api/v1/merchant/stores/${storeId}/products`)
          .set(shop.owner)
          .send({ categoryId: category, name, priceMinor: '1000', ...extra })
          .expect(201)
      ).body.data.id as string;
    const tablets = await make('Tablets', { requiresPrescription: true, nameAr: 'أقراص' });
    const cream = await make('Cream', { description: 'For the skin' });
    const hidden = await make('Old tonic');
    const gone = await make('Removed');
    await edit(shop.owner, storeId, hidden, { isActive: false }).expect(200);
    await http()
      .delete(`/api/v1/merchant/stores/${storeId}/products/${gone}`)
      .set(shop.owner)
      .expect(200);

    const list = async (query: Record<string, string | number> = {}) =>
      (
        await http()
          .get(`/api/v1/admin/stores/${storeId}/products`)
          .query(query)
          .set(ops)
          .expect(200)
      ).body as { data: { id: string }[]; meta: { nextCursor: string | null } };
    const ids = async (query: Record<string, string> = {}) =>
      (await list(query)).data.map((p) => p.id);

    const first = await list({ limit: 2 });
    expect(first.data.map((p) => p.id)).toEqual([hidden, cream]);
    expect(first.data[0]).toMatchObject({ isActive: false, categoryName: 'Cabinet' });
    expect(first.data[1]).toMatchObject({
      description: 'For the skin',
      categoryNameAr: 'خزانة',
      requiresPrescription: false,
      imageUrl: null,
    });
    const second = await list({ limit: 2, cursor: first.meta.nextCursor! });
    expect(second.data.map((p) => p.id)).toEqual([tablets]);
    expect(second.meta.nextCursor).toBeNull();

    expect(await ids({ q: 'CREA' })).toEqual([cream]);
    expect(await ids({ q: 'أقر' })).toEqual([tablets]);
    expect(await ids({ requiresPrescription: 'true' })).toEqual([tablets]);
    expect(await ids({ requiresPrescription: 'false' })).toEqual([hidden, cream]);
    expect(await ids({ requiresPrescription: 'true', q: 'cream' })).toEqual([]);
    await http()
      .get(`/api/v1/admin/stores/${storeId}/products?requiresPrescription=yes`)
      .set(ops)
      .expect(400);
    await http().get(`/api/v1/admin/stores/${randomUUID()}/products`).set(ops).expect(404);
    for (const auth of [shop.owner, await world.staff('SUPPORT'), await world.staff('FINANCE')]) {
      await http().get(`/api/v1/admin/stores/${storeId}/products`).set(auth).expect(403);
    }
  });

  it('staff set a missing mark once, with a reason and an audit row; it then cannot be ordered', async () => {
    const product = await stocked('Unmarked medicine');
    const b = await quoted(product.id);
    const set = (auth: Auth, storeId: string, body: Record<string, unknown>) =>
      http()
        .post(`/api/v1/admin/stores/${storeId}/products/${product.id}/prescription-mark`)
        .set(auth)
        .send(body);
    await set(shop.owner, shop.storeId, { reason: 'not mine to do' }).expect(403);
    for (const role of ['SUPPORT', 'FINANCE'] as const) {
      await set(await world.staff(role), shop.storeId, { reason: 'not my job' }).expect(403);
    }
    await set(ops, shop.storeId, { reason: ' x ' }).expect(400);
    await set(ops, other.storeId, { reason: 'wrong branch' }).expect(404);
    await set(ops, shop.storeId, { reason: 'seen on the licence review' }).expect(200);
    const again = await set(ops, shop.storeId, { reason: 'again' }).expect(409);
    expect(again.body.error.code).toBe('PRESCRIPTION_ALREADY_MARKED');

    const audit = await db.auditLog.findMany({
      where: { action: 'catalog.prescription_marked', resourceId: product.id },
    });
    expect(audit).toHaveLength(1);
    expect(audit[0]!.actorId).not.toBeNull();
    expect(audit[0]!.metadata).toMatchObject({
      storeId: shop.storeId,
      reason: 'seen on the licence review',
    });
    const res = await order(b, b.quoteId).expect(422);
    expect(res.body.error.code).toBe('PRESCRIPTION_REQUIRED');
  });
});
