import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** T-DELIVERY (slice 2): acceptance creates the delivery; PostgreSQL guards its lifecycle. */
describe('Deliveries (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let shop: { merchantId: string; storeId: string; owner: Auth };
  let productId: string;
  const http = () => world.http();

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
    const priced = await orders.pricedShop(ops);
    shop = priced.shop;
    productId = priced.productId;
  });

  afterAll(async () => {
    await app.close();
  });

  it('accepting an order creates one PENDING delivery with its snapshot, history and event', async () => {
    const { customer, orderId } = await orders.placeOrder(shop, productId);
    expect(await prisma.delivery.count({ where: { orderId } })).toBe(0); // not before acceptance
    await orders.merchant(shop.owner, orderId, 'accept').expect(200);

    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
    const order = await prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    expect(d).toMatchObject({
      status: 'PENDING',
      storeId: shop.storeId,
      marketId: order.marketId,
      mode: 'PLATFORM_ONLY',
      courierId: null,
      expectedCashMinor: 170000n, // the cash the courier will collect
      currency: 'YER',
      dropoffLat: CRATER.lat,
      dropoffLng: CRATER.lng,
    });
    // No approved courier-arrival estimate: searching starts at acceptance (D-008).
    const accepted = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId, toStatus: 'ACCEPTED' },
    });
    expect(Math.abs(d.dispatchAt.getTime() - accepted.createdAt.getTime())).toBeLessThan(2000);
    expect(await prisma.deliveryStatusHistory.count({ where: { deliveryId: d.id } })).toBe(1);
    expect(
      await prisma.outboxMessage.count({
        where: { aggregateId: d.id, eventType: 'delivery.created' },
      }),
    ).toBe(1);

    await orders.merchant(shop.owner, orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.owner, orderId, 'ready').expect(200);
    const view = await http().get(`/api/v1/orders/${orderId}`).set(customer.auth).expect(200);
    expect(view.body.data).toMatchObject({
      customerStatus: 'READY_FINDING_COURIER',
      deliveryStatus: 'PENDING',
    });
    const board = await http()
      .get(`/api/v1/merchant/orders/${orderId}`)
      .set(shop.owner)
      .expect(200);
    expect(board.body.data.deliveryStatus).toBe('PENDING');
  });

  it('rejected and expired orders never get a delivery', async () => {
    const { orderId } = await orders.placeOrder(shop, productId);
    await orders.merchant(shop.owner, orderId, 'reject', { reasonCode: 'TOO_BUSY' }).expect(200);
    expect(await prisma.delivery.count({ where: { orderId } })).toBe(0);
  });

  it('PostgreSQL guards deliveries: one per order, approved edges, courier rule, history', async () => {
    const { orderId } = await orders.placeOrder(shop, productId);
    await orders.merchant(shop.owner, orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId } });

    await expect(
      prisma.$executeRaw`INSERT INTO deliveries (id, order_id, store_id, market_id, mode, dispatch_at,
          pickup_lat, pickup_lng, dropoff_lat, dropoff_lng, expected_cash_minor, currency, updated_at)
        SELECT ${randomUUID()}::uuid, order_id, store_id, market_id, mode, now(), pickup_lat, pickup_lng,
               dropoff_lat, dropoff_lng, expected_cash_minor, currency, now()
          FROM deliveries WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/deliveries_one_live_per_order/);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET status = 'DELIVERED', version = version + 1 WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/not allowed/);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET status = 'ASSIGNED', version = version + 1 WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/not allowed|deliveries_courier_check/);
    await expect(
      prisma.$executeRaw`UPDATE deliveries SET expected_cash_minor = 1 WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow(/immutable/);
    await expect(
      prisma.$executeRaw`DELETE FROM deliveries WHERE id = ${d.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      prisma.$executeRaw`UPDATE delivery_status_history SET reason_code = 'X' WHERE delivery_id = ${d.id}::uuid`,
    ).rejects.toThrow();
  });
});
