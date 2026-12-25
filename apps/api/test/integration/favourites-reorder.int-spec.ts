import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, OUTSIDE, rand } from '../helpers/marketplace.js';

/** T-MOBILE-011: favourite stores, and "order again" at today's prices. */
type Customer = Awaited<ReturnType<ReturnType<typeof marketplace>['customer']>>;
interface Shop {
  merchantId: string;
  storeId: string;
  owner: Auth;
}
interface Product {
  id: string;
  variants: { id: string; name: string }[];
  optionGroups: { id: string; options: { id: string; name: string }[] }[];
}
interface Line {
  productId: string;
  quantity: number;
  variantId?: string;
  optionIds?: string[];
}

describe('Favourites and order again (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: Shop;
  let grocery: Shop;
  const http = () => world.http();

  const product = async (s: Shop, name: string, priceMinor = '10000', extra: object = {}) => {
    const cat = await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/categories`)
      .set(s.owner)
      .send({ name: `C ${randomUUID().slice(0, 8)}` })
      .expect(201);
    const p = await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/products`)
      .set(s.owner)
      .send({ categoryId: cat.body.data.id, name, priceMinor, ...extra })
      .expect(201);
    return p.body.data as Product;
  };

  const availability = (s: Shop, productId: string, body: object) =>
    http()
      .put(`/api/v1/merchant/stores/${s.storeId}/products/${productId}/availability`)
      .set(s.owner)
      .send(body)
      .expect(200);

  const setStock = async (s: Shop, productId: string, onHand: number) => {
    const item = await prisma.inventoryItem.findFirstOrThrow({ where: { productId } });
    await http()
      .post(`/api/v1/merchant/stores/${s.storeId}/inventory/${item.id}/adjust`)
      .set(s.owner)
      .send({ onHand, reason: 'Stock count' })
      .expect(201);
  };

  const addToCart = (c: Customer, s: Shop, line: Line) =>
    http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: s.storeId, ...line });

  const cart = async (c: Customer) =>
    (await http().get('/api/v1/cart').set(c.auth).expect(200)).body.data as {
      storeId: string | null;
      items: { productId: string; quantity: number; unitPriceMinor: string; optionIds: string[] }[];
    };

  const emptyCart = (c: Customer) => http().delete('/api/v1/cart').set(c.auth).expect(200);

  /** A placed order of these lines, cancelled by the customer unless `open`. */
  async function pastOrder(c: Customer, s: Shop, lines: Line[], options: { open?: boolean } = {}) {
    for (const line of lines) await addToCart(c, s, line).expect(201);
    const addressId = (
      await http()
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
        .expect(201)
    ).body.data.id as string;
    const quoteId = (
      await http()
        .post('/api/v1/checkout/quote')
        .set(c.auth)
        .send({ addressId, paymentMethod: 'CASH' })
        .expect(201)
    ).body.data.quoteId as string;
    const order = (
      await http()
        .post('/api/v1/orders')
        .set(c.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({
          quoteId,
          addressId,
          paymentMethod: 'CASH',
          ...(s === grocery ? { missingItemsPolicy: 'REMOVE_AND_CONTINUE' } : {}),
        })
        .expect(201)
    ).body.data as { id: string; items: { orderItemId: string; productId: string }[] };
    if (!options.open) {
      await http()
        .post(`/api/v1/orders/${order.id}/cancel`)
        .set(c.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({})
        .expect(200);
    }
    return order;
  }

  const again = (c: Customer, orderId: string, body: object = {}) =>
    http().post(`/api/v1/orders/${orderId}/reorder`).set(c.auth).send(body);

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
    grocery = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
  });

  afterAll(async () => {
    await app.close();
  });

  // ── Favourites ──

  const add = (c: Customer, storeId: string) =>
    http().put(`/api/v1/me/favourite-stores/${storeId}`).set(c.auth);
  const remove = (c: Customer, storeId: string) =>
    http().delete(`/api/v1/me/favourite-stores/${storeId}`).set(c.auth);
  const ids = async (c: Customer) =>
    (await http().get('/api/v1/me/favourite-stores/ids').set(c.auth).expect(200)).body.data
      .storeIds as string[];
  const favourites = async (c: Customer, at = CRATER) =>
    (
      await http()
        .get('/api/v1/me/favourite-stores')
        .query({ ...at, marketId: geo.marketId })
        .set(c.auth)
        .expect(200)
    ).body.data as { id: string; openNow: { open: boolean }; opensNext: unknown }[];

  it('adds, lists and removes; repeating is harmless; each customer has their own', async () => {
    const c = await world.customer();
    const other = await world.customer();
    expect(await favourites(c)).toEqual([]);
    await add(c, shop.storeId).expect(200);
    await add(c, shop.storeId).expect(200);
    expect(await ids(c)).toEqual([shop.storeId]);
    expect((await favourites(c)).map((s) => s.id)).toEqual([shop.storeId]);

    expect(await ids(other)).toEqual([]);
    await remove(other, shop.storeId).expect(200);
    expect(await ids(c)).toEqual([shop.storeId]);

    await remove(c, shop.storeId).expect(200);
    await remove(c, shop.storeId).expect(200);
    expect(await ids(c)).toEqual([]);
  });

  it('is for signed-in customers only and checks its input', async () => {
    const c = await world.customer();
    await http().get('/api/v1/me/favourite-stores/ids').expect(401);
    await http().put(`/api/v1/me/favourite-stores/${shop.storeId}`).expect(401);
    await http().get('/api/v1/me/favourite-stores/ids').set(shop.owner).expect(403);
    await http().put(`/api/v1/me/favourite-stores/${shop.storeId}`).set(ops).expect(403);
    await add(c, 'not-an-id').expect(400);
    await http().get('/api/v1/me/favourite-stores').set(c.auth).expect(400);
    const unknown = await add(c, randomUUID()).expect(404);
    expect(unknown.body.error.code).toBe('STORE_NOT_FOUND');
  });

  it('shows stores as the store list does: closed stays, hidden and out of reach are left out', async () => {
    const c = await world.customer();
    const closing = await world.merchantWithStore(ops, geo);
    const hiding = await world.merchantWithStore(ops, geo);
    await add(c, closing.storeId).expect(200);
    await add(c, hiding.storeId).expect(200);

    await http()
      .put(`/api/v1/merchant/stores/${closing.storeId}/hours`)
      .set(closing.owner)
      .send({ intervals: [] })
      .expect(200);
    const listed = await favourites(c);
    // Open first, as the home list orders them.
    expect(listed.map((s) => [s.id, s.openNow.open])).toEqual([
      [hiding.storeId, true],
      [closing.storeId, false],
    ]);
    expect(listed[1]).toHaveProperty('opensNext', null);
    expect(await favourites(c, OUTSIDE)).toEqual([]);

    await prisma.store.update({ where: { id: hiding.storeId }, data: { status: 'PAUSED' } });
    expect((await favourites(c)).map((s) => s.id)).toEqual([closing.storeId]);
    // Still marked: adding again is harmless, and it comes back with the store.
    await add(c, hiding.storeId).expect(200);
    await add(await world.customer(), hiding.storeId).expect(404);
    await prisma.store.update({ where: { id: hiding.storeId }, data: { status: 'ACTIVE' } });
    expect(await favourites(c)).toHaveLength(2);
    await prisma.store.update({ where: { id: hiding.storeId }, data: { status: 'PAUSED' } });
    await remove(c, hiding.storeId).expect(200);
    expect(await ids(c)).toEqual([closing.storeId]);
  });

  it('keeps one mark under concurrent adds, and the bound under concurrent different ones', async () => {
    const c = await world.customer();
    const results = await Promise.all(Array.from({ length: 8 }, () => add(c, shop.storeId)));
    expect(results.map((r) => r.status)).toEqual(Array(8).fill(200));
    expect(await ids(c)).toEqual([shop.storeId]);

    const full = await world.customer();
    const template = await prisma.store.findUniqueOrThrow({ where: { id: shop.storeId } });
    const rows = Array.from({ length: 103 }, () => ({
      id: randomUUID(),
      merchantId: template.merchantId,
      cityId: template.cityId,
      name: `Fav ${rand()}`,
      kind: template.kind,
      addressText: template.addressText,
      latitude: template.latitude,
      longitude: template.longitude,
      status: 'ACTIVE' as const,
      deliveryMode: template.deliveryMode,
      inventoryMode: template.inventoryMode,
      prepTimeMinutes: 15,
    }));
    await prisma.store.createMany({ data: rows });
    await prisma.favouriteStore.createMany({
      data: rows.slice(0, 98).map((r) => ({ customerId: full.userId, storeId: r.id })),
    });
    const extra = await Promise.all(rows.slice(98).map((r) => add(full, r.id)));
    expect(extra.filter((r) => r.status === 200)).toHaveLength(2);
    expect(extra.filter((r) => r.body.error?.code === 'FAVOURITES_FULL')).toHaveLength(3);
    expect(await ids(full)).toHaveLength(100);
    // Hidden afterwards, so they do not crowd the other tests' lists.
    await prisma.store.updateMany({
      where: { id: { in: rows.map((r) => r.id) } },
      data: { status: 'PAUSED' },
    });
  });

  // ── Order again ──

  it('fills the cart at current prices and says which changed, leaving the old order alone', async () => {
    const c = await world.customer();
    const rice = await product(shop, 'Rice', '10000', {
      optionGroups: [
        {
          name: 'Extra',
          minSelect: 0,
          maxSelect: 2,
          options: [{ name: 'Egg', priceMinor: '500' }],
        },
      ],
    });
    const tea = await product(shop, 'Tea', '2000');
    const egg = rice.optionGroups[0]!.options[0]!.id;
    const order = await pastOrder(c, shop, [
      { productId: rice.id, quantity: 2, optionIds: [egg] },
      { productId: tea.id, quantity: 1 },
    ]);
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${rice.id}`)
      .set(shop.owner)
      .send({ priceMinor: '12000' })
      .expect(200);

    const res = await again(c, order.id).expect(200);
    expect(res.body.data).toMatchObject({
      storeId: shop.storeId,
      currency: 'YER',
      filled: true,
      changes: [],
      priceChanges: [
        { productName: 'Rice', oldUnitPriceMinor: '10500', newUnitPriceMinor: '12500' },
      ],
    });
    expect((await cart(c)).items).toEqual([
      expect.objectContaining({
        productId: rice.id,
        quantity: 2,
        unitPriceMinor: '12000',
        optionIds: [egg],
      }),
      expect.objectContaining({ productId: tea.id, quantity: 1, unitPriceMinor: '2000' }),
    ]);
    const kept = await prisma.orderItem.findMany({
      where: { orderId: order.id },
      orderBy: { position: 'asc' },
    });
    expect(kept.map((i) => i.unitPriceMinor)).toEqual([10000n, 2000n]);
  });

  it('leaves out what cannot be bought, with the reason for each', async () => {
    const c = await world.customer();
    const group = (min: number) => ({
      optionGroups: [
        {
          name: 'Sauce',
          minSelect: min,
          maxSelect: 1,
          options: [{ name: 'Hot' }, { name: 'Mild' }],
        },
      ],
    });
    const fine = await product(shop, 'Fine');
    const removed = await product(shop, 'Removed');
    const soldOut = await product(shop, 'Sold out');
    const medicine = await product(shop, 'Medicine');
    const optionGone = await product(shop, 'Option gone', '10000', group(1));
    const optionSoldOut = await product(shop, 'Option sold out', '10000', group(0));
    const newRule = await product(shop, 'New rule', '10000', group(0));
    const sized = await product(shop, 'Sized', '10000', {
      variants: [
        { name: 'Small', priceMinor: '8000' },
        { name: 'Large', priceMinor: '12000' },
      ],
    });
    const hot = (p: Product) => p.optionGroups[0]!.options[0]!.id;
    const order = await pastOrder(c, shop, [
      { productId: fine.id, quantity: 1 },
      { productId: removed.id, quantity: 1 },
      { productId: soldOut.id, quantity: 1 },
      { productId: medicine.id, quantity: 1 },
      { productId: optionGone.id, quantity: 1, optionIds: [hot(optionGone)] },
      { productId: optionSoldOut.id, quantity: 1, optionIds: [hot(optionSoldOut)] },
      { productId: newRule.id, quantity: 1 },
      { productId: sized.id, quantity: 1, variantId: sized.variants[0]!.id },
    ]);
    await http()
      .delete(`/api/v1/merchant/stores/${shop.storeId}/products/${removed.id}`)
      .set(shop.owner)
      .expect(200);
    await availability(shop, soldOut.id, { available: false });
    await availability(shop, optionSoldOut.id, { available: false, optionId: hot(optionSoldOut) });
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${medicine.id}`)
      .set(shop.owner)
      .send({ requiresPrescription: true })
      .expect(200);
    // No API removes a choice or changes a group's limits yet; an import or a fix could.
    await prisma.productOption.delete({ where: { id: hot(optionGone) } });
    await prisma.productOptionGroup.update({
      where: { id: newRule.optionGroups[0]!.id },
      data: { minSelect: 1 },
    });
    await prisma.productVariant.update({
      where: { id: sized.variants[0]!.id },
      data: { isActive: false },
    });

    const res = await again(c, order.id).expect(200);
    const changes = res.body.data.changes as {
      productName: string;
      reason: string;
      addedQuantity: number;
    }[];
    expect(changes.map((x) => [x.productName, x.reason, x.addedQuantity])).toEqual([
      ['Removed', 'REMOVED', 0],
      ['Sold out', 'UNAVAILABLE', 0],
      ['Medicine', 'PRESCRIPTION', 0],
      ['Option gone', 'OPTION_GONE', 0],
      ['Option sold out', 'UNAVAILABLE', 0],
      ['New rule', 'OPTIONS_CHANGED', 0],
      ['Sized', 'OPTION_GONE', 0],
    ]);
    expect((await cart(c)).items.map((i) => i.productId)).toEqual([fine.id]);
  });

  it('reduces to the stock there is now, across lines of one product, and says so', async () => {
    const c = await world.customer();
    const milk = await product(grocery, 'Milk', '800', {
      optionGroups: [{ name: 'Bag', minSelect: 0, maxSelect: 1, options: [{ name: 'Paper' }] }],
    });
    const bread = await product(grocery, 'Bread', '300');
    await setStock(grocery, milk.id, 10);
    await setStock(grocery, bread.id, 5);
    const paper = milk.optionGroups[0]!.options[0]!.id;
    const order = await pastOrder(c, grocery, [
      { productId: milk.id, quantity: 3 },
      { productId: milk.id, quantity: 3, optionIds: [paper] },
      { productId: bread.id, quantity: 2 },
    ]);
    await setStock(grocery, milk.id, 4);
    await setStock(grocery, bread.id, 0);

    const res = await again(c, order.id).expect(200);
    expect(
      res.body.data.changes.map(
        (x: {
          productName: string;
          reason: string;
          orderedQuantity: number;
          addedQuantity: number;
        }) => [x.productName, x.reason, x.orderedQuantity, x.addedQuantity],
      ),
    ).toEqual([
      ['Milk', 'STOCK', 3, 1],
      ['Bread', 'STOCK', 2, 0],
    ]);
    expect((await cart(c)).items.map((i) => i.quantity)).toEqual([3, 1]);
    // Nothing is reserved by filling a cart.
    const item = await prisma.inventoryItem.findFirstOrThrow({ where: { productId: milk.id } });
    expect(item.reserved).toBe(0);
  });

  it('repeats what the order ended with, after items were removed before acceptance', async () => {
    const c = await world.customer();
    const water = await product(grocery, 'Water', '200');
    const juice = await product(grocery, 'Juice', '900');
    await setStock(grocery, water.id, 20);
    await setStock(grocery, juice.id, 20);
    const order = await pastOrder(
      c,
      grocery,
      [
        { productId: water.id, quantity: 4 },
        { productId: juice.id, quantity: 1 },
      ],
      { open: true },
    );
    const line = (productId: string) => order.items.find((i) => i.productId === productId)!;
    await http()
      .post(`/api/v1/merchant/orders/${order.id}/unavailable-items`)
      .set(grocery.owner)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({
        expectedStatus: 'PLACED',
        items: [
          { orderItemId: line(water.id).orderItemId, unavailableQuantity: 3 },
          { orderItemId: line(juice.id).orderItemId, unavailableQuantity: 1 },
        ],
      })
      .expect(200);
    const open = await again(c, order.id).expect(422);
    expect(open.body.error.code).toBe('ORDER_STILL_OPEN');
    await http()
      .post(`/api/v1/orders/${order.id}/cancel`)
      .set(c.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({})
      .expect(200);

    const res = await again(c, order.id).expect(200);
    expect(res.body.data.changes).toEqual([]);
    expect((await cart(c)).items).toEqual([
      expect.objectContaining({ productId: water.id, quantity: 1 }),
    ]);
  });

  it('asks before replacing what the cart holds, from this store or another', async () => {
    const c = await world.customer();
    const soup = await product(shop, 'Soup');
    const salad = await product(shop, 'Salad');
    const soap = await product(grocery, 'Soap');
    await setStock(grocery, soap.id, 5);
    const order = await pastOrder(c, shop, [{ productId: soup.id, quantity: 2 }]);

    await addToCart(c, shop, { productId: salad.id, quantity: 1 }).expect(201);
    const same = await again(c, order.id).expect(409);
    expect(same.body.error.code).toBe('CART_NOT_EMPTY');
    expect((await cart(c)).items.map((i) => i.productId)).toEqual([salad.id]);
    await again(c, order.id, { replaceCart: true }).expect(200);
    expect((await cart(c)).items).toEqual([
      expect.objectContaining({ productId: soup.id, quantity: 2 }),
    ]);
    // Asking again changes nothing, so it needs no consent.
    await again(c, order.id).expect(200);
    expect((await cart(c)).items).toHaveLength(1);

    await emptyCart(c);
    await addToCart(c, grocery, { productId: soap.id, quantity: 1 }).expect(201);
    const elsewhere = await again(c, order.id).expect(409);
    expect(elsewhere.body.error).toMatchObject({
      code: 'CART_STORE_MISMATCH',
      details: [{ field: 'storeId', issue: grocery.storeId }],
    });
    expect((await cart(c)).storeId).toBe(grocery.storeId);
    await again(c, order.id, { replaceCart: true }).expect(200);
    expect((await cart(c)).storeId).toBe(shop.storeId);
  });

  it('never empties the cart when nothing can be bought again', async () => {
    const c = await world.customer();
    const gone = await product(shop, 'Gone');
    const kept = await product(shop, 'Kept');
    const order = await pastOrder(c, shop, [{ productId: gone.id, quantity: 1 }]);
    await availability(shop, gone.id, { available: false });
    await addToCart(c, shop, { productId: kept.id, quantity: 1 }).expect(201);
    for (const body of [{}, { replaceCart: true }]) {
      const res = await again(c, order.id, body).expect(200);
      expect(res.body.data).toMatchObject({ filled: false, changes: [{ reason: 'UNAVAILABLE' }] });
    }
    expect((await cart(c)).items.map((i) => i.productId)).toEqual([kept.id]);
  });

  it('is only for the own order, of a store that is still shown', async () => {
    const c = await world.customer();
    const store = await world.merchantWithStore(ops, geo);
    const bun = await product(store, 'Bun');
    const order = await pastOrder(c, store, [{ productId: bun.id, quantity: 1 }]);

    const intruder = await world.customer();
    const foreign = await again(intruder, order.id).expect(404);
    expect(foreign.body.error.code).toBe('ORDER_NOT_FOUND');
    expect((await cart(intruder)).items).toEqual([]);
    await again(c, randomUUID()).expect(404);
    await again(c, 'nope').expect(400);
    await again(c, order.id, { replaceCart: 'yes' }).expect(400);
    await again(c, order.id, { priceMinor: '1' }).expect(400);
    await http().post(`/api/v1/orders/${order.id}/reorder`).expect(401);
    await http().post(`/api/v1/orders/${order.id}/reorder`).set(store.owner).expect(403);

    // Closed: the cart takes it, as it does for adding; the quote will refuse.
    await http()
      .put(`/api/v1/merchant/stores/${store.storeId}/hours`)
      .set(store.owner)
      .send({ intervals: [] })
      .expect(200);
    await again(c, order.id).expect(200);
    await emptyCart(c);
    await prisma.store.update({ where: { id: store.storeId }, data: { status: 'PAUSED' } });
    const hidden = await again(c, order.id).expect(404);
    expect(hidden.body.error.code).toBe('STORE_NOT_FOUND');
    expect((await cart(c)).items).toEqual([]);
  });

  it('does not double the cart or lose an addition under concurrent requests', async () => {
    const c = await world.customer();
    const one = await product(shop, 'One');
    const two = await product(shop, 'Two');
    const order = await pastOrder(c, shop, [{ productId: one.id, quantity: 2 }]);
    const results = await Promise.all(Array.from({ length: 6 }, () => again(c, order.id)));
    expect(results.map((r) => r.status)).toEqual(Array(6).fill(200));
    expect((await cart(c)).items.map((i) => i.quantity)).toEqual([2]);

    for (let round = 0; round < 5; round += 1) {
      await emptyCart(c);
      const [filled, added] = await Promise.all([
        again(c, order.id),
        addToCart(c, shop, { productId: two.id, quantity: 1 }),
      ]);
      expect(added.status).toBe(201);
      const items = (await cart(c)).items.map((i) => i.productId).sort();
      // Whichever came first: the addition stays, and nothing was replaced without consent.
      if (filled.status === 200) expect(items).toEqual([one.id, two.id].sort());
      else {
        expect(filled.body.error.code).toBe('CART_NOT_EMPTY');
        expect(items).toEqual([two.id]);
      }
    }
  });
});
