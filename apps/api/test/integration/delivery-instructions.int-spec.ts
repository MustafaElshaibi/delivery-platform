import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** T-ORDER-017: what the courier should do at the door, chosen at checkout. */
describe('Delivery instructions (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  it('reach the assigned courier, not the offer, and stay as they were placed', async () => {
    const shop = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(shop.shop, shop.productId, {
      deliveryInstructions: ['DO_NOT_RING', 'CALL_ON_ARRIVAL'],
    });
    const mine = await http()
      .get(`/api/v1/orders/${placed.orderId}`)
      .set(placed.customer.auth)
      .expect(200);
    const chosen = ['DO_NOT_RING', 'CALL_ON_ARRIVAL'];
    expect(mine.body.data.address.deliveryInstructions).toEqual(chosen);

    const courier = await world.courier(ops, shop.geo.cityId, {
      online: true,
      location: { lat: CRATER.lat + 0.002, lng: CRATER.lng },
    });
    await orders.merchant(shop.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const offer = await http().get('/api/v1/courier/offers/current').set(courier.auth).expect(200);
    expect(JSON.stringify(offer.body.data)).not.toContain('DO_NOT_RING');
    await http()
      .post(`/api/v1/courier/offers/${offer.body.data.offerId as string}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', orders.key())
      .send({})
      .expect(200);
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(courier.auth)
      .expect(200);
    expect(current.body.data.customer.deliveryInstructions).toEqual(chosen);

    await expect(
      prisma.order.update({ where: { id: placed.orderId }, data: { deliveryInstructions: [] } }),
    ).rejects.toThrow(/immutable/);
  });

  it('are optional, known and named once', async () => {
    const shop = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(shop.shop, shop.productId);
    const view = await http()
      .get(`/api/v1/orders/${placed.orderId}`)
      .set(placed.customer.auth)
      .expect(200);
    expect(view.body.data.address.deliveryInstructions).toEqual([]);

    for (const deliveryInstructions of [
      ['LEAVE_AT_DOOR'],
      ['DO_NOT_RING', 'DO_NOT_RING'],
      'DO_NOT_RING',
      [null],
    ]) {
      const refused = await http()
        .post('/api/v1/orders')
        .set(placed.customer.auth)
        .set('Idempotency-Key', orders.key())
        .send({
          quoteId: randomUUID(),
          addressId: randomUUID(),
          paymentMethod: 'CASH',
          deliveryInstructions,
        });
      expect([refused.status, refused.body.error.code]).toEqual([400, 'VALIDATION_FAILED']);
    }
  });
});
