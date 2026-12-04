import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-005/006, T-PAY-CASH-002 (matrix rows 13–14, D-012, D-023): the courier's journey
 * from offer to handover against real PostgreSQL.
 */
describe('Courier delivery flow (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /**
   * Own market and shop (no couriers from other tests), one order accepted, one online courier
   * who accepted the offer.
   */
  async function assigned(extra: { grocery?: boolean } = {}) {
    const priced = await orders.pricedShop(ops);
    let shop = priced.shop;
    let productId = priced.productId;
    if (extra.grocery) {
      shop = await world.merchantWithStore(ops, priced.geo, { kind: 'GROCERY' });
      const cat = await http()
        .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
        .set(shop.owner)
        .send({ name: 'Dairy' })
        .expect(201);
      productId = (
        await http()
          .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
          .set(shop.owner)
          .send({ categoryId: cat.body.data.id, name: 'Milk 1 L', priceMinor: '80000' })
          .expect(201)
      ).body.data.id as string;
      const stock = await http()
        .get(`/api/v1/merchant/stores/${shop.storeId}/inventory`)
        .set(shop.owner)
        .expect(200);
      await http()
        .post(
          `/api/v1/merchant/stores/${shop.storeId}/inventory/${stock.body.data[0].itemId}/adjust`,
        )
        .set(shop.owner)
        .send({ onHand: 10, reason: 'Delivery received' })
        .expect(201);
    }
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(shop, productId, {
      quantity: extra.grocery ? 3 : 1,
      ...(extra.grocery ? { missingItemsPolicy: 'ASK_ME' } : {}),
    });
    await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    expect(offer.courierId).toBe(courier.userId);
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    return { ...priced, shop, productId, courier, ...placed, deliveryId: delivery.id };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('offer → store → pickup when ready → on the way → delivered with exact cash: order completed', async () => {
    const t = await assigned();

    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(current.body.data).toMatchObject({
      deliveryId: t.deliveryId,
      status: 'ASSIGNED',
      customer: {
        phone: t.customer.phone, // contact during the assignment only (D-023)
        addressLabel: 'Home',
        addressDetails: 'Aden, Aden, Crater — Crater, near the old market, blue door',
      },
      items: [{ name: 'Kofta', quantity: 1 }],
      cashToCollectMinor: '170000',
      currency: 'YER',
      currencyExponent: 2,
    });

    await act(t.courier.auth, t.deliveryId, 'arrived', { expectedStatus: 'ASSIGNED' }).expect(200);
    const early = await act(t.courier.auth, t.deliveryId, 'picked-up');
    expect([early.status, early.body.error.code]).toEqual([409, 'ORDER_NOT_READY']);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(t.courier.auth, t.deliveryId, 'picked-up').expect(200);
    const stale = await act(t.courier.auth, t.deliveryId, 'departed', {
      expectedStatus: 'AT_STORE',
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'DELIVERY_STATE_CONFLICT']);
    await act(t.courier.auth, t.deliveryId, 'departed', { expectedStatus: 'PICKED_UP' }).expect(
      200,
    );

    const onTheWay = await http()
      .get(`/api/v1/orders/${t.orderId}`)
      .set(t.customer.auth)
      .expect(200);
    expect(onTheWay.body.data.customerStatus).toBe('ON_THE_WAY');
    // The assigned courier keeps sharing location while delivering, even offline.
    await http()
      .put('/api/v1/courier/me/availability')
      .set(t.courier.auth)
      .send({ available: false })
      .expect(200);
    await http()
      .post('/api/v1/courier/me/location')
      .set(t.courier.auth)
      .send({ ...near, recordedAt: new Date().toISOString() })
      .expect(200);

    const done = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: '170000',
    }).expect(200);
    expect(done.body.data).toMatchObject({ to: 'DELIVERED', collectionOutcome: 'EXACT' });

    const order = await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200);
    expect(order.body.data).toMatchObject({
      status: 'COMPLETED',
      customerStatus: 'DELIVERED',
      deliveryStatus: 'DELIVERED',
      payment: { status: 'COLLECTED' },
    });
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } });
    expect(payment).toMatchObject({
      collectedMinor: 170000n,
      collectionOutcome: 'EXACT',
      collectedBy: t.courier.userId,
    });
    expect(await prisma.cashDiscrepancy.count({ where: { paymentId: payment.id } })).toBe(0);
    const history = await prisma.deliveryStatusHistory.findMany({
      where: { deliveryId: t.deliveryId },
      orderBy: { createdAt: 'asc' },
    });
    expect(history.map((h) => h.toStatus)).toEqual([
      'PENDING',
      'SEARCHING',
      'ASSIGNED',
      'AT_STORE',
      'PICKED_UP',
      'EN_ROUTE',
      'DELIVERED',
    ]);
    // Access ends with the assignment (D-023).
    const after = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(after.body.data).toBeNull();
    const again = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: '170000',
    });
    expect(again.status).toBe(409);
  });

  it('a short collection is recorded as such and opens a discrepancy (never full payment)', async () => {
    const t = await assigned();
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(t.courier.auth, t.deliveryId, step).expect(200);
    }
    const missing = await act(t.courier.auth, t.deliveryId, 'delivered', {});
    expect(missing.status).toBe(400);
    const done = await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: '160000',
    }).expect(200);
    expect(done.body.data.collectionOutcome).toBe('SHORT');
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } });
    const discrepancy = await prisma.cashDiscrepancy.findFirstOrThrow({
      where: { paymentId: payment.id },
    });
    expect(discrepancy).toMatchObject({
      kind: 'CUSTOMER_COLLECTION_SHORTAGE',
      status: 'OPEN',
      expectedMinor: 170000n,
      collectedMinor: 160000n,
      differenceMinor: -10000n,
    });
  });

  it('release before pickup reassigns; the old courier is locked out; strangers get 404', async () => {
    const t = await assigned();
    const second = await world.courier(ops, t.geo.cityId, { online: true, location: near });
    const released = await act(t.courier.auth, t.deliveryId, 'release', {
      reason: 'Flat tyre',
    }).expect(200);
    expect(released.body.data).toMatchObject({ from: 'ASSIGNED', to: 'SEARCHING' });
    const next = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'PENDING' },
    });
    expect(next.courierId).toBe(second.userId); // the releasing courier is not asked again
    const stale = await act(t.courier.auth, t.deliveryId, 'arrived');
    expect([stale.status, stale.body.error.code]).toEqual([409, 'ASSIGNMENT_NOT_CURRENT']);
    const nobody = await act(second.auth, t.deliveryId, 'arrived'); // offered, not assigned
    expect(nobody.status).toBe(404);
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier.auth)
      .expect(200);
    expect(current.body.data).toBeNull();
    const assignments = await prisma.deliveryAssignment.findMany({
      where: { deliveryId: t.deliveryId },
    });
    expect(assignments.map((a) => [a.status, a.endReason])).toEqual([['RELEASED', 'Flat tyre']]);

    await http()
      .post(`/api/v1/courier/offers/${next.id}/accept`)
      .set(second.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(second.auth, t.deliveryId, 'arrived').expect(200);
    await act(second.auth, t.deliveryId, 'picked-up').expect(200);
    const late = await act(second.auth, t.deliveryId, 'release', { reason: 'Changed my mind' });
    expect([late.status, late.body.error.code]).toEqual([409, 'RELEASE_NOT_ALLOWED']);
  });

  it('grocery pickup takes the reserved stock out of the store', async () => {
    const t = await assigned({ grocery: true });
    const item = () => prisma.inventoryItem.findFirstOrThrow({ where: { productId: t.productId } });
    expect([(await item()).onHand, (await item()).reserved]).toEqual([10, 3]);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(t.courier.auth, t.deliveryId, 'arrived').expect(200);
    await act(t.courier.auth, t.deliveryId, 'picked-up').expect(200);
    expect([(await item()).onHand, (await item()).reserved]).toEqual([7, 0]);
    const reservation = await prisma.inventoryReservation.findFirstOrThrow({
      where: { orderId: t.orderId },
    });
    expect(reservation.status).toBe('COMMITTED');
  });
});
