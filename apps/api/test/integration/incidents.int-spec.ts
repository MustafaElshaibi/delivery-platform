import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { CourierDeliveryService } from '../../src/modules/delivery/application/courier-delivery.service.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { FulfilmentRegistry } from '../../src/modules/delivery/delivery.public.js';
import { InventoryService } from '../../src/modules/inventory/inventory.public.js';
import { MerchantQueries } from '../../src/modules/merchants/merchants.public.js';
import { PaymentsService } from '../../src/modules/payments/payments.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { IdempotencyService } from '../../src/platform/idempotency/idempotency.service.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/** T-DELIVERY-007 (D-009): failed deliveries after pickup, custody and resolution. */
describe('Failed deliveries and incidents (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /** Own market; an order picked up and on its way with an online courier. */
  async function enRoute() {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, d.id, step).expect(200);
    }
    return { ...priced, ...placed, courier, deliveryId: d.id };
  }

  /** The courier service with the D-009 wait set to 0 (the wait itself is tested separately). */
  function withoutWait(): CourierDeliveryService {
    return new CourierDeliveryService(
      prisma,
      app.get(IdempotencyService),
      app.get(OutboxWriter),
      app.get(FulfilmentRegistry),
      app.get(InventoryService),
      app.get(PaymentsService),
      dispatch,
      app.get(MerchantQueries),
      { ...app.get<AppEnv>(APP_ENV), DELIVERY_UNREACHABLE_WAIT_MINUTES: 0 },
    );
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
    support = await world.staff('SUPPORT');
  });

  afterAll(async () => {
    await app.close();
  });

  it('an unreachable customer needs 2 contact attempts and a 10-minute wait; safety does not', async () => {
    const t = await enRoute();
    const oneCall = await act(t.courier.auth, t.deliveryId, 'failed', {
      cause: 'CUSTOMER_UNREACHABLE',
      contactAttempts: 1,
    });
    expect([oneCall.status, oneCall.body.error.code]).toEqual([422, 'CONTACT_ATTEMPTS_REQUIRED']);
    const noWait = await act(t.courier.auth, t.deliveryId, 'failed', {
      cause: 'CUSTOMER_UNREACHABLE',
      contactAttempts: 2,
    });
    expect([noWait.status, noWait.body.error.code]).toEqual([422, 'WAIT_REQUIRED']);
    expect((await act(t.courier.auth, t.deliveryId, 'failed', {})).status).toBe(400);

    await withoutWait().act(
      t.courier.userId,
      t.deliveryId,
      'failed',
      { cause: 'CUSTOMER_UNREACHABLE', contactAttempts: 2, note: 'No answer at the door' },
      key(),
    );
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect(incident).toMatchObject({
      cause: 'CUSTOMER_UNREACHABLE',
      status: 'OPEN',
      contactAttempts: 2,
    });

    const safety = await enRoute();
    await act(safety.courier.auth, safety.deliveryId, 'failed', {
      cause: 'SAFETY_INCIDENT',
    }).expect(200);
  });

  it('a failure keeps custody and cash open; the courier gets no new work until it is resolved', async () => {
    const t = await enRoute();
    const failed = await act(t.courier.auth, t.deliveryId, 'failed', {
      cause: 'CUSTOMER_REFUSED',
      note: 'Customer refused the order at the door',
    }).expect(200);
    expect(failed.body.data).toMatchObject({ from: 'EN_ROUTE', to: 'FAILED' });

    const order = await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200);
    expect(order.body.data).toMatchObject({ status: 'READY', customerStatus: 'DELIVERY_PROBLEM' });
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } })).status).toBe(
      'EXPECTED',
    );
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect(assignment.status).toBe('ACTIVE'); // the goods are still with the courier
    const suspend = await http()
      .post(`/api/v1/admin/couriers/${t.courier.userId}/suspend`)
      .set(ops)
      .send({ reason: 'Customer complaint' });
    expect([suspend.status, suspend.body.error.code]).toEqual([409, 'COURIER_HAS_ACTIVE_DELIVERY']);

    // A new order nearby is not offered to a courier holding goods of an open incident.
    const next = await orders.placeOrder(t.shop, t.productId);
    await orders.merchant(t.shop.owner, next.orderId, 'accept').expect(200);
    const d2 = await prisma.delivery.findFirstOrThrow({ where: { orderId: next.orderId } });
    await dispatch.startDue(d2.id);
    expect(await prisma.deliveryOffer.count({ where: { deliveryId: d2.id } })).toBe(0);
  });

  it('support resolves: a return needs the branch confirmation; the order fails, cash is not collected', async () => {
    const t = await enRoute();
    await act(t.courier.auth, t.deliveryId, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    const listed = await http()
      .get('/api/v1/admin/delivery-incidents?status=OPEN')
      .set(support)
      .expect(200);
    const incident = listed.body.data.find(
      (i: { deliveryId: string }) => i.deliveryId === t.deliveryId,
    );
    expect(incident).toMatchObject({ cause: 'INCORRECT_ADDRESS', orderId: t.orderId });
    expect(typeof incident.storeName).toBe('string');
    expect(incident.storeName.length).toBeGreaterThan(0);
    // The branch board shows the problem and that a return confirmation is still missing.
    const board = () =>
      http().get(`/api/v1/merchant/orders/${t.orderId}`).set(t.shop.owner).expect(200);
    expect((await board()).body.data).toMatchObject({
      deliveryStatus: 'FAILED',
      deliveryIncident: { cause: 'INCORRECT_ADDRESS', open: true, returnConfirmed: false },
    });
    const resolve = (auth: Auth, body: object) =>
      http().post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`).set(auth).send(body);

    await resolve(t.courier.auth, {
      resolution: 'LOST',
      responsibleParty: 'UNDETERMINED',
      note: 'x',
    }).expect(403);
    const early = await resolve(support, {
      resolution: 'RETURNED_TO_STORE',
      responsibleParty: 'CUSTOMER',
      note: 'Customer gave a wrong address',
    });
    expect([early.status, early.body.error.code]).toEqual([409, 'RETURN_NOT_CONFIRMED']);
    expect(
      (await prisma.deliveryIncident.findUniqueOrThrow({ where: { id: incident.id } })).status,
    ).toBe('OPEN');

    const stranger = await world.merchantWithStore(ops, t.geo);
    await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(stranger.owner)
      .expect(404);
    const confirmed = await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    // A second click keeps the first confirmation.
    const repeated = await http()
      .post(`/api/v1/merchant/orders/${t.orderId}/confirm-return`)
      .set(t.shop.owner)
      .expect(200);
    expect(repeated.body.data.storeConfirmedAt).toBe(confirmed.body.data.storeConfirmedAt);
    expect((await board()).body.data.deliveryIncident).toMatchObject({
      open: true,
      returnConfirmed: true,
    });

    const done = await resolve(support, {
      resolution: 'RETURNED_TO_STORE',
      responsibleParty: 'CUSTOMER',
      note: 'Customer gave a wrong address',
    }).expect(200);
    expect(done.body.data).toMatchObject({ status: 'RESOLVED', resolution: 'RETURNED_TO_STORE' });
    const again = await resolve(support, {
      resolution: 'LOST',
      responsibleParty: 'UNDETERMINED',
      note: 'again',
    });
    expect(again.body.error.code).toBe('INCIDENT_ALREADY_RESOLVED');
    expect((await board()).body.data.deliveryIncident).toMatchObject({ open: false });

    const d = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect(d.status).toBe('RETURNED');
    const order = await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200);
    expect(order.body.data).toMatchObject({
      status: 'FULFILLMENT_FAILED',
      customerStatus: 'DELIVERY_FAILED',
      closedReason: 'INCORRECT_ADDRESS',
    });
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } })).status).toBe(
      'NOT_COLLECTED',
    );
    expect(
      (await prisma.deliveryAssignment.findFirstOrThrow({ where: { deliveryId: t.deliveryId } }))
        .status,
    ).toBe('COMPLETED');
    expect(
      await prisma.auditLog.count({
        where: { action: 'delivery.incident_resolved', resourceId: t.deliveryId },
      }),
    ).toBe(1);
  });

  it('lost goods keep the delivery FAILED; the courier is free again after resolution', async () => {
    const t = await enRoute();
    await act(t.courier.auth, t.deliveryId, 'failed', { cause: 'GOODS_DAMAGED_OR_MISSING' }).expect(
      200,
    );
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(ops)
      .send({ resolution: 'LOST', responsibleParty: 'UNDETERMINED', note: 'Bag lost on the way' })
      .expect(200);
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).status).toBe(
      'FAILED',
    );

    const next = await orders.placeOrder(t.shop, t.productId);
    await orders.merchant(t.shop.owner, next.orderId, 'accept').expect(200);
    const d2 = await prisma.delivery.findFirstOrThrow({ where: { orderId: next.orderId } });
    await dispatch.startDue(d2.id);
    expect(
      (await prisma.deliveryOffer.findFirstOrThrow({ where: { deliveryId: d2.id } })).courierId,
    ).toBe(t.courier.userId);
  });
});
