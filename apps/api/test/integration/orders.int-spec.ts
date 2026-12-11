import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

type Customer = { userId: string; auth: Auth };

/**
 * T-ORDER-002/003/004, T-PAY-CASH-001, T-ORDER-009 (D-021), T-SEC-002 (part): placing cash orders
 * through the real API, with PostgreSQL enforcing the snapshot, history and transitions.
 */
describe('Orders (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let grocery: { merchantId: string; storeId: string; owner: Auth };
  let ids: { kofta: string; salad: string; milk: string; milkItem: string };
  const http = () => world.http();

  const product = async (owner: Auth, storeId: string, name: string, priceMinor: string) => {
    const cat = await http()
      .post(`/api/v1/merchant/stores/${storeId}/categories`)
      .set(owner)
      .send({ name: `C ${name} ${randomUUID().slice(0, 6)}` })
      .expect(201);
    return (
      await http()
        .post(`/api/v1/merchant/stores/${storeId}/products`)
        .set(owner)
        .send({ categoryId: cat.body.data.id, name, priceMinor })
        .expect(201)
    ).body.data.id as string;
  };

  const address = async (c: Customer) =>
    (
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

  /** Cart + address + quote; returns what POST /orders needs. */
  const checkout = async (
    c: Customer,
    storeId: string,
    lines: { productId: string; quantity: number }[],
  ) => {
    for (const l of lines) {
      await http()
        .post('/api/v1/cart/items')
        .set(c.auth)
        .send({ storeId, ...l, replaceCart: true })
        .expect(201);
    }
    const addressId = await address(c);
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    return { addressId, quoteId: quote.body.data.quoteId as string, quote: quote.body.data };
  };

  const place = (c: Customer, body: Record<string, unknown>, key = `k-${randomUUID()}`) =>
    http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key)
      .send({ paymentMethod: 'CASH', ...body });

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
    geo = await world.geography(ops);
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope: 'MARKET', scopeId: geo.marketId, deliveryFeeMinor: '65000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: geo.marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1500,
        fixture: true,
      })
      .expect(201);
    await world.marketCashLimit(finance, geo.marketId);
    shop = await world.merchantWithStore(ops, geo);
    grocery = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    const milk = await product(grocery.owner, grocery.storeId, 'Milk 1 L', '80000');
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    const milkItem = stock.body.data.find(
      (r: { productId: string }) => r.productId === milk,
    ).itemId;
    await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/inventory/${milkItem}/adjust`)
      .set(grocery.owner)
      .send({ onHand: 1, reason: 'One left' })
      .expect(201);
    ids = {
      kofta: await product(shop.owner, shop.storeId, 'Kofta', '120000'),
      salad: await product(shop.owner, shop.storeId, 'Salad', '62475'),
      milk,
      milkItem,
    };
  });

  afterAll(async () => {
    await app.close();
  });

  it('places a cash order: snapshot, cash obligation, history, event, cleared cart', async () => {
    const c = await world.customer();
    const { addressId, quoteId } = await checkout(c, shop.storeId, [
      { productId: ids.kofta, quantity: 1 },
      { productId: ids.salad, quantity: 2 },
    ]);
    const res = await place(c, { quoteId, addressId, notes: 'No onions' }).expect(201);
    const order = res.body.data;
    expect(order).toMatchObject({
      status: 'PLACED',
      customerStatus: 'WAITING_FOR_STORE',
      currency: 'YER',
      notes: 'No onions',
      missingItemsPolicy: null,
      totals: {
        itemsSubtotalMinor: '244950',
        exactPayableMinor: '309950',
        cashRoundingMinor: '50',
        payableMinor: '310000',
      },
      payment: { method: 'CASH', status: 'EXPECTED', expectedMinor: '310000' },
      address: { label: 'Home', location: CRATER },
    });
    expect(
      order.items.map((i: { productName: string; quantity: number }) => [
        i.productName,
        i.quantity,
      ]),
    ).toEqual([
      ['Kofta', 1],
      ['Salad', 2],
    ]);
    const deadline = Date.parse(order.acceptanceDeadline) - Date.parse(order.placedAt);
    expect(deadline).toBe(8 * 60_000); // D-006 default
    const row = await prisma.order.findUniqueOrThrow({ where: { id: order.id } });
    expect(row).toMatchObject({
      commissionMinor: 36743n,
      marketId: geo.marketId,
      serviceAreaId: geo.areaId,
      deliveryMode: 'PLATFORM_ONLY',
      contactPhone: expect.stringMatching(/^\+9677/), // account phone fallback
    });
    expect(row.reminderAt!.getTime() - row.placedAt!.getTime()).toBe(3 * 60_000);

    expect((await http().get('/api/v1/cart').set(c.auth).expect(200)).body.data.items).toEqual([]);
    const history = await http()
      .get(`/api/v1/orders/${order.id}/status-history`)
      .set(c.auth)
      .expect(200);
    expect(history.body.data).toEqual([
      expect.objectContaining({ fromStatus: null, toStatus: 'PLACED', actorType: 'CUSTOMER' }),
    ]);
    const event = await prisma.outboxMessage.findFirst({
      where: { aggregateId: order.id, eventType: 'order.placed' },
    });
    expect(event?.payload).toMatchObject({ orderId: order.id, storeId: shop.storeId });

    // The saved address can change; the order keeps its snapshot.
    await http()
      .patch(`/api/v1/me/addresses/${addressId}`)
      .set(c.auth)
      .send({ label: 'Office' })
      .expect(200);
    expect(
      (await http().get(`/api/v1/orders/${order.id}`).set(c.auth).expect(200)).body.data.address
        .label,
    ).toBe('Home');
    const list = await http().get('/api/v1/orders').set(c.auth).expect(200);
    expect(list.body.data[0]).toMatchObject({
      id: order.id,
      payableMinor: '310000',
      customerStatus: 'WAITING_FOR_STORE',
    });

    const intruder = await world.customer();
    await http().get(`/api/v1/orders/${order.id}`).set(intruder.auth).expect(404);
    await http().get(`/api/v1/orders/${order.id}/status-history`).set(intruder.auth).expect(404);
  });

  it('is idempotent: a retry replays; a different body with the same key is refused', async () => {
    const c = await world.customer();
    const { addressId, quoteId } = await checkout(c, shop.storeId, [
      { productId: ids.kofta, quantity: 1 },
    ]);
    const key = `retry-${randomUUID()}`;
    const first = await place(c, { quoteId, addressId }, key).expect(201);
    const again = await place(c, { quoteId, addressId }, key).expect(201);
    expect(again.headers['idempotent-replayed']).toBe('true');
    expect(again.body.data.id).toBe(first.body.data.id);
    expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(1);
    const reused = await place(c, { quoteId, addressId, notes: 'different' }, key);
    expect([reused.status, reused.body.error.code]).toEqual([422, 'IDEMPOTENCY_KEY_REUSED']);
    const noKey = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .send({ quoteId, addressId, paymentMethod: 'CASH' });
    expect(noKey.status).toBe(400);
  });

  it('a changed price returns QUOTE_CHANGED with a fresh quote; the same key then succeeds', async () => {
    const c = await world.customer();
    const { addressId, quoteId } = await checkout(c, shop.storeId, [
      { productId: ids.salad, quantity: 1 },
    ]);
    await http()
      .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${ids.salad}`)
      .set(shop.owner)
      .send({ priceMinor: '70000' })
      .expect(200);
    try {
      const key = `changed-${randomUUID()}`;
      const changed = await place(c, { quoteId, addressId }, key);
      expect([changed.status, changed.body.error.code]).toEqual([409, 'QUOTE_CHANGED']);
      const freshId = changed.body.error.details.find(
        (d: { field: string }) => d.field === 'quoteId',
      ).issue;
      expect(freshId).not.toBe(quoteId);
      const fresh = await http().get(`/api/v1/checkout/quotes/${freshId}`).set(c.auth).expect(200);
      expect(fresh.body.data.itemsSubtotalMinor).toBe('70000');
      expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(0);
      const ok = await place(c, { quoteId: freshId, addressId }, key).expect(201);
      expect(ok.body.data.totals.itemsSubtotalMinor).toBe('70000');
    } finally {
      await http()
        .patch(`/api/v1/merchant/stores/${shop.storeId}/products/${ids.salad}`)
        .set(shop.owner)
        .send({ priceMinor: '62475' })
        .expect(200);
    }
  });

  it('D-021: a verified phone is required, and only one active cash order for a new customer', async () => {
    const unverified = await world.customer({ verified: false });
    const u = await checkout(unverified, shop.storeId, [{ productId: ids.kofta, quantity: 1 }]);
    const refused = await place(unverified, { quoteId: u.quoteId, addressId: u.addressId });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'PHONE_NOT_VERIFIED']);

    const c = await world.customer();
    const a = await checkout(c, shop.storeId, [{ productId: ids.kofta, quantity: 1 }]);
    const b = { ...a };
    // Two different requests at the same moment: the per-customer lock lets exactly one through.
    const [r1, r2] = await Promise.all([
      place(c, { quoteId: a.quoteId, addressId: a.addressId }),
      place(c, { quoteId: b.quoteId, addressId: b.addressId }),
    ]);
    const outcomes = [r1, r2].map((r) => (r.status === 201 ? 'created' : r.body.error.code));
    expect(outcomes.filter((o) => o === 'created')).toHaveLength(1);
    const loser = outcomes.find((o) => o !== 'created');
    expect(['CASH_ORDER_LIMIT', 'CART_EMPTY']).toContain(loser);
    expect(await prisma.order.count({ where: { customerId: c.userId } })).toBe(1);

    const next = await checkout(c, shop.storeId, [{ productId: ids.salad, quantity: 1 }]);
    const limited = await place(c, { quoteId: next.quoteId, addressId: next.addressId });
    expect([limited.status, limited.body.error.code]).toEqual([422, 'CASH_ORDER_LIMIT']);
  });

  it('grocery: needs a missing-items choice and reserves stock; the last unit goes to one order', async () => {
    const [c1, c2] = [await world.customer(), await world.customer()];
    const q1 = await checkout(c1, grocery.storeId, [{ productId: ids.milk, quantity: 1 }]);
    const q2 = await checkout(c2, grocery.storeId, [{ productId: ids.milk, quantity: 1 }]);
    const noPolicy = await place(c1, { quoteId: q1.quoteId, addressId: q1.addressId });
    expect([noPolicy.status, noPolicy.body.error.code]).toEqual([
      400,
      'MISSING_ITEMS_POLICY_REQUIRED',
    ]);

    const [r1, r2] = await Promise.all([
      place(c1, { quoteId: q1.quoteId, addressId: q1.addressId, missingItemsPolicy: 'ASK_ME' }),
      place(c2, {
        quoteId: q2.quoteId,
        addressId: q2.addressId,
        missingItemsPolicy: 'CANCEL_ORDER',
      }),
    ]);
    const statuses = [r1.status, r2.status].sort();
    expect(statuses).toEqual([201, 422]);
    const loser = r1.status === 422 ? r1 : r2;
    expect(loser.body.error.code).toBe('INSUFFICIENT_STOCK');
    const winner = r1.status === 201 ? r1 : r2;
    expect(winner.body.data.missingItemsPolicy).toMatch(/ASK_ME|CANCEL_ORDER/);

    const item = await prisma.inventoryItem.findUniqueOrThrow({ where: { id: ids.milkItem } });
    expect([item.onHand, item.reserved]).toEqual([1, 1]);
    const reservation = await prisma.inventoryReservation.findFirstOrThrow({
      where: { orderId: winner.body.data.id },
    });
    expect([reservation.status, reservation.expiresAt]).toEqual(['ACTIVE', null]); // cash: no window
  });

  it('PostgreSQL guards the order: immutable snapshot, approved transitions, append-only history', async () => {
    const c = await world.customer();
    const q = await checkout(c, shop.storeId, [{ productId: ids.kofta, quantity: 1 }]);
    const id = (await place(c, { quoteId: q.quoteId, addressId: q.addressId }).expect(201)).body
      .data.id as string;
    await expect(
      prisma.$executeRaw`UPDATE orders SET payable_minor = 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE orders SET contact_phone = '+967770000000' WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`UPDATE orders SET status = 'COMPLETED', version = version + 1 WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/not allowed/);
    await expect(
      prisma.$executeRaw`UPDATE orders SET status = 'EXPIRED', version = version + 1, closed_reason = 'X', closed_at = now() WHERE id = ${id}::uuid`,
    ).rejects.toThrow(/deadline not reached/);
    await expect(prisma.$executeRaw`DELETE FROM orders WHERE id = ${id}::uuid`).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE order_status_history SET reason_code = 'X' WHERE order_id = ${id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE order_items SET quantity = 5 WHERE order_id = ${id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`INSERT INTO payments (id, order_id, market_id, method, status, currency, expected_minor, updated_at)
        VALUES (${randomUUID()}::uuid, ${id}::uuid, ${geo.marketId}::uuid, 'CASH', 'EXPECTED', 'YER', 1, now())`,
    ).rejects.toThrow(/payments_one_live_per_order/);
    await expect(
      prisma.$executeRaw`INSERT INTO payments (id, order_id, market_id, method, status, currency, expected_minor, updated_at)
        VALUES (${randomUUID()}::uuid, ${id}::uuid, ${geo.marketId}::uuid, 'CASH', 'CAPTURED', 'YER', 1, now())`,
    ).rejects.toThrow(/payments_state_set_check|payments_captured_check/);
  });
});
