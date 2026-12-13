import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { OrderPaymentAdapter } from '../../src/modules/ordering/application/order-payment.adapter.js';
import { PaymentDeadlineService } from '../../src/modules/payments/payments.public.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER } from '../helpers/marketplace.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * Reservation status machine (order-lifecycle §4): the `inventory_reservations_guard` trigger
 * under the runtime role, and ACTIVE → EXPIRED when an unpaid online order's window passes.
 */
describe('Inventory reservation guard and expiry (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let deadlines: PaymentDeadlineService;
  let shop: { storeId: string; owner: Auth };
  let productId: string;
  let stockId: string;
  const key = () => `k-${randomUUID()}`;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    w = await onlineWorld(app);
    deadlines = app.get(PaymentDeadlineService);
    w.fake.setDefaultScenario('session');
    await w.enableOnline();

    // A tracked-stock branch: only those create reservations (D-010).
    shop = await w.world.merchantWithStore(w.ops, w.geo, { kind: 'GROCERY' });
    const category = await w
      .http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    productId = (
      await w
        .http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
        .set(shop.owner)
        .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
        .expect(201)
    ).body.data.id as string;
    const stock = await w
      .http()
      .get(`/api/v1/merchant/stores/${shop.storeId}/inventory`)
      .set(shop.owner)
      .expect(200);
    stockId = stock.body.data.find((r: { productId: string }) => r.productId === productId)
      .itemId as string;
    await w
      .http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/inventory/${stockId}/adjust`)
      .set(shop.owner)
      .send({ onHand: 100, reason: 'Delivery received' })
      .expect(201);
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  async function place(paymentMethod: 'CASH' | 'ONLINE') {
    const customer = await w.world.customer();
    await w
      .http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: shop.storeId, productId, quantity: 2 })
      .expect(201);
    const addressId = (
      await w
        .http()
        .post('/api/v1/me/addresses')
        .set(customer.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market, blue door',
          location: CRATER,
          marketId: w.geo.marketId,
        })
        .expect(201)
    ).body.data.id as string;
    const quote = await w
      .http()
      .post('/api/v1/checkout/quote')
      .set(customer.auth)
      .send({ addressId, paymentMethod })
      .expect(201);
    const placed = await w
      .http()
      .post('/api/v1/orders')
      .set(customer.auth)
      .set('Idempotency-Key', key())
      .send({
        quoteId: quote.body.data.quoteId,
        addressId,
        paymentMethod,
        missingItemsPolicy: 'CANCEL_ORDER', // grocery stores require a choice (D-015)
      })
      .expect(201);
    return { customer, orderId: placed.body.data.id as string };
  }

  const reservationOf = (orderId: string) =>
    w.prisma.inventoryReservation.findFirstOrThrow({ where: { orderId } });
  const item = () => w.prisma.inventoryItem.findUniqueOrThrow({ where: { id: stockId } });

  /** Owner role with triggers off: builds a state the runtime role cannot reach directly. */
  const force = (sql: string, params: unknown[]) =>
    w.withOwner(async (db) => {
      await db.query('BEGIN');
      await db.query("SET LOCAL session_replication_role = 'replica'");
      await db.query(sql, params);
      await db.query('COMMIT');
    });

  /** Runs an update as the runtime role and rolls it back, so allowed edges change nothing. */
  async function attempt(sql: string): Promise<void> {
    const rollback = new Error('rollback');
    await w.prisma
      .$transaction(async (tx) => {
        await tx.$executeRawUnsafe(sql);
        throw rollback;
      })
      .catch((error: unknown) => {
        if (error !== rollback) throw error;
      });
  }

  const setStatus = (id: string, status: string) =>
    `UPDATE inventory_reservations SET status = '${status}' WHERE id = '${id}'::uuid`;

  it('allows ACTIVE → COMMITTED, RELEASED and WRITTEN_OFF; EXPIRED only past a deadline', async () => {
    const cash = await reservationOf((await place('CASH')).orderId);
    expect(cash.expiresAt).toBeNull();
    for (const to of ['COMMITTED', 'RELEASED', 'WRITTEN_OFF']) {
      await expect(attempt(setStatus(cash.id, to))).resolves.toBeUndefined();
    }
    await expect(attempt(setStatus(cash.id, 'EXPIRED'))).rejects.toThrow(/no passed deadline/);

    const online = await reservationOf((await place('ONLINE')).orderId);
    expect(online.expiresAt!.getTime()).toBeGreaterThan(Date.now());
    await expect(attempt(setStatus(online.id, 'EXPIRED'))).rejects.toThrow(/no passed deadline/);
    await force(
      "UPDATE inventory_reservations SET expires_at = now() - interval '1 second' WHERE id = $1",
      [online.id],
    );
    // The deadline is read from the old row, so clearing it in the same update is allowed.
    await expect(
      attempt(
        `UPDATE inventory_reservations SET status = 'EXPIRED', expires_at = NULL WHERE id = '${online.id}'::uuid`,
      ),
    ).resolves.toBeUndefined();
  });

  it('freezes COMMITTED, RELEASED, EXPIRED and WRITTEN_OFF rows', async () => {
    const statuses = ['ACTIVE', 'COMMITTED', 'RELEASED', 'EXPIRED', 'WRITTEN_OFF'];
    const r = await reservationOf((await place('CASH')).orderId);
    for (const from of statuses.slice(1)) {
      await force(
        'UPDATE inventory_reservations SET status = $2::"ReservationStatus" WHERE id = $1',
        [r.id, from],
      );
      for (const to of statuses.filter((s) => s !== from)) {
        await expect(attempt(setStatus(r.id, to))).rejects.toThrow(`reservation ${from} is final`);
      }
      for (const change of ['quantity = 1', "expires_at = now() + interval '1 hour'"]) {
        await expect(
          attempt(`UPDATE inventory_reservations SET ${change} WHERE id = '${r.id}'::uuid`),
        ).rejects.toThrow(`reservation ${from} is final`);
      }
      expect((await reservationOf(r.orderId)).status).toBe(from);
    }
    await force("UPDATE inventory_reservations SET status = 'ACTIVE' WHERE id = $1", [r.id]);
  });

  it('keeps identity fixed, never grows a quantity, starts ACTIVE and is never deleted', async () => {
    const orderId = (await place('CASH')).orderId;
    const r = await reservationOf(orderId);
    const where = `WHERE id = '${r.id}'::uuid`;
    await expect(
      attempt(`UPDATE inventory_reservations SET order_id = '${randomUUID()}'::uuid ${where}`),
    ).rejects.toThrow(/identity is immutable/);
    await expect(
      attempt(`UPDATE inventory_reservations SET quantity = quantity + 1 ${where}`),
    ).rejects.toThrow(/cannot grow/);
    await expect(
      w.prisma.inventoryReservation.create({
        data: { orderId: randomUUID(), itemId: stockId, quantity: 1, status: 'RELEASED' },
      }),
    ).rejects.toThrow(/starts ACTIVE/);
    await expect(
      w.prisma.$executeRawUnsafe(`DELETE FROM inventory_reservations ${where}`),
    ).rejects.toThrow(/permission denied/);
    await expect(
      w.withOwner((db) => db.query('DELETE FROM inventory_reservations WHERE id = $1', [r.id])),
    ).rejects.toThrow(/never deleted/);
  });

  it('expires reservations when the payment window closes, returning the stock', async () => {
    const before = await item();
    const { orderId } = await place('ONLINE');
    expect((await item()).reserved).toBe(before.reserved + 2);
    await w.ageWindow(orderId, 3600);
    expect(await deadlines.runDeadline(orderId)).toBe('CANCELLED');

    const r = await reservationOf(orderId);
    expect([r.status, r.expiresAt]).toEqual(['EXPIRED', null]);
    const after = await item();
    expect([after.reserved, after.onHand]).toEqual([before.reserved, before.onHand]);
    const movements = await w.prisma.inventoryMovement.findMany({
      where: { orderId },
      orderBy: { createdAt: 'asc' },
    });
    expect(movements.map((m) => [m.type, m.onHandDelta, m.reservedDelta, m.reason])).toEqual([
      ['RESERVE', 0, 2, null],
      ['RELEASE', 0, -2, 'PAYMENT_EXPIRED'],
    ]);
    expect(await deadlines.runDeadline(orderId)).toBe('NOOP'); // nothing is applied twice
    expect((await item()).reserved).toBe(before.reserved);
  });

  it('releases, and still cancels, if a reservation deadline has not passed', async () => {
    const before = await item();
    const { orderId } = await place('ONLINE');
    await w.ageWindow(orderId, 3600);
    await force(
      "UPDATE inventory_reservations SET expires_at = now() + interval '1 hour' WHERE order_id = $1",
      [orderId],
    );
    expect(await deadlines.runDeadline(orderId)).toBe('CANCELLED');
    expect((await reservationOf(orderId)).status).toBe('RELEASED');
    expect((await item()).reserved).toBe(before.reserved);
  });

  it('releases, not expires, on a failed payment or a customer cancel while unpaid', async () => {
    const before = await item();
    const failed = await place('ONLINE');
    await w.prisma.$transaction((tx) =>
      app.get(OrderPaymentAdapter).cancelForPayment(tx, failed.orderId, 'PAYMENT_FAILED'),
    );
    const cancelled = await place('ONLINE');
    await w
      .http()
      .post(`/api/v1/orders/${cancelled.orderId}/cancel`)
      .set(cancelled.customer.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'AWAITING_PAYMENT' })
      .expect(200);
    for (const { orderId } of [failed, cancelled]) {
      expect((await reservationOf(orderId)).status).toBe('RELEASED');
    }
    const after = await item();
    expect([after.reserved, after.onHand]).toEqual([before.reserved, before.onHand]);
  });
});
