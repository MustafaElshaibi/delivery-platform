import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-ORDER-005 remainder and T-WEB-003 (D-007, cross-domain matrix row 10, ADR-0019): staff cancel
 * an accepted cash order before pickup in one transaction (delivery, stock, cash, record, audit),
 * and read any order through the monitor (contact only in the audited detail).
 */
describe('Staff order tools (real API + PostgreSQL)', () => {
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
  const errorOf = (res: { status: number; body: { error?: { code: string } } }) => [
    res.status,
    res.body.error?.code,
  ];

  const cancel = (auth: Auth, orderId: string, body: object, idem = key()) =>
    http()
      .post(`/api/v1/admin/orders/${orderId}/cancel`)
      .set(auth)
      .set('Idempotency-Key', idem)
      .send(body);
  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /**
   * Own market, a grocery branch with 10 tracked units of milk, an online courier near it, and a
   * placed order for 3 units, accepted by the branch (the search starts at acceptance).
   */
  async function accepted(opts: { courier?: boolean } = {}) {
    const priced = await orders.pricedShop(ops);
    const shop = await world.merchantWithStore(ops, priced.geo, { kind: 'GROCERY' });
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Dairy' })
      .expect(201);
    const productId = (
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
      .post(`/api/v1/merchant/stores/${shop.storeId}/inventory/${stock.body.data[0].itemId}/adjust`)
      .set(shop.owner)
      .send({ onHand: 10, reason: 'Delivery received' })
      .expect(201);
    const courier = opts.courier
      ? await world.courier(ops, priced.geo.cityId, { online: true, location: near })
      : null;
    const placed = await orders.placeOrder(shop, productId, {
      quantity: 3,
      missingItemsPolicy: 'ASK_ME',
    });
    await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    const item = () => prisma.inventoryItem.findFirstOrThrow({ where: { productId } });
    return { ...priced, shop, productId, courier, ...placed, deliveryId: delivery.id, item };
  }

  /** The courier takes the offer of [t]'s delivery. */
  async function take(t: Awaited<ReturnType<typeof accepted>>) {
    await dispatch.startDue(t.deliveryId);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(t.courier!.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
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

  it('accepted, no courier yet: cancelled with the delivery, stock released, cash voided, recorded', async () => {
    const t = await accepted();
    expect([(await t.item()).onHand, (await t.item()).reserved]).toEqual([10, 3]);
    const body = {
      reasonCode: 'CUSTOMER_ASKED_SUPPORT',
      note: 'Customer called: ordered by mistake',
      inventory: 'RELEASE',
      expectedStatus: 'ACCEPTED',
    };
    const idem = key();
    const res = await cancel(support, t.orderId, body, idem).expect(200);
    expect(res.body.data).toMatchObject({ from: 'ACCEPTED', to: 'CANCELLED' });
    // Replay: the same answer, nothing applied twice.
    const replay = await cancel(support, t.orderId, body, idem).expect(200);
    expect(replay.body.data).toEqual(res.body.data);

    expect([(await t.item()).onHand, (await t.item()).reserved]).toEqual([10, 0]);
    const payment = await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } });
    expect(payment.status).toBe('VOIDED');
    const delivery = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect(delivery).toMatchObject({ status: 'CANCELLED', closedReason: 'ORDER_CANCELLED' });
    expect(
      await prisma.orderCancellation.findUniqueOrThrow({ where: { orderId: t.orderId } }),
    ).toMatchObject({
      fromStatus: 'ACCEPTED',
      actorType: 'SUPPORT',
      reasonCode: 'CUSTOMER_ASKED_SUPPORT',
      inventoryDisposition: 'RELEASED',
      paymentConsequence: 'CASH_VOIDED',
      deliveryId: t.deliveryId,
      deliveryStatus: 'PENDING',
      courierId: null,
      responsibleParty: 'UNDETERMINED',
      compensationReview: true,
    });
    expect(
      await prisma.auditLog.count({
        where: { action: 'order.cancelled_by_staff', resourceId: t.orderId },
      }),
    ).toBe(1);
    for (const eventType of ['order.cancelled', 'delivery.cancelled']) {
      expect(
        await prisma.outboxMessage.count({
          where: { eventType, aggregateId: { in: [t.orderId, t.deliveryId] } },
        }),
      ).toBe(1);
    }
    // D-021: the cancelled order no longer counts as active, so the customer can order again.
    const again = await orders.placeOrder(t.shop, t.productId, {
      quantity: 1,
      missingItemsPolicy: 'ASK_ME',
      customer: t.customer,
    });
    expect(again.orderId).not.toBe(t.orderId);
    // A cancelled delivery is never searched for.
    expect(await dispatch.startDue(t.deliveryId)).toBe(false);
    expect(await dispatch.offerNext(t.deliveryId)).toBeNull();
  });

  it('preparing, searching: the open offer is withdrawn, the goods written off', async () => {
    const t = await accepted({ courier: true });
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await dispatch.startDue(t.deliveryId);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'PENDING' },
    });

    await cancel(ops, t.orderId, {
      reasonCode: 'STORE_CANNOT_FULFIL',
      note: 'Branch called: milk spoiled during preparation',
      inventory: 'WRITE_OFF',
    }).expect(200);

    expect((await prisma.deliveryOffer.findUniqueOrThrow({ where: { id: offer.id } })).status).toBe(
      'WITHDRAWN',
    );
    const late = await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(t.courier!.auth)
      .set('Idempotency-Key', key())
      .send({});
    expect(errorOf(late)).toEqual([409, 'OFFER_NOT_AVAILABLE']);
    // Written off: out of stock for good (D-010), with a movement saying so.
    expect([(await t.item()).onHand, (await t.item()).reserved]).toEqual([7, 0]);
    expect(
      await prisma.inventoryMovement.count({ where: { orderId: t.orderId, type: 'WRITE_OFF' } }),
    ).toBe(1);
    expect(
      await prisma.orderCancellation.findUniqueOrThrow({ where: { orderId: t.orderId } }),
    ).toMatchObject({
      actorType: 'ADMIN',
      fromStatus: 'PREPARING',
      inventoryDisposition: 'WRITTEN_OFF',
      deliveryStatus: 'SEARCHING',
    });
    await dispatch.sweep();
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).status).toBe(
      'CANCELLED',
    );
  });

  it('ready, courier at the store: released at once, told, and free for the next delivery', async () => {
    const t = await accepted({ courier: true });
    await take(t);
    await act(t.courier!.auth, t.deliveryId, 'arrived').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);

    await cancel(support, t.orderId, {
      reasonCode: 'SUSPECTED_FRAUD',
      note: 'Customer phone reported for repeated fake orders',
      inventory: 'RELEASE',
    }).expect(200);

    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect(assignment).toMatchObject({ status: 'CANCELLED', endReason: 'ORDER_CANCELLED' });
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(t.courier!.auth)
      .expect(200);
    expect(current.body.data).toBeNull();
    const stale = await act(t.courier!.auth, t.deliveryId, 'picked-up');
    expect(errorOf(stale)).toEqual([409, 'ASSIGNMENT_NOT_CURRENT']);
    const event = await prisma.outboxMessage.findFirstOrThrow({
      where: { eventType: 'delivery.cancelled', aggregateId: t.deliveryId },
    });
    expect(event.payload).toMatchObject({
      from: 'AT_STORE',
      to: 'CANCELLED',
      courierId: t.courier!.userId,
    });
    expect(
      await prisma.orderCancellation.findUniqueOrThrow({ where: { orderId: t.orderId } }),
    ).toMatchObject({ deliveryStatus: 'AT_STORE', courierId: t.courier!.userId });

    // The courier holds nothing now: the next order of the market can be offered and taken.
    const next = await orders.placeOrder(t.shop, t.productId, {
      quantity: 1,
      missingItemsPolicy: 'ASK_ME',
    });
    await orders.merchant(t.shop.owner, next.orderId, 'accept').expect(200);
    const d2 = await prisma.delivery.findFirstOrThrow({ where: { orderId: next.orderId } });
    await take({ ...t, deliveryId: d2.id });
  });

  it('after pickup: refused, nothing changes (the failed-delivery workflow applies)', async () => {
    const t = await accepted({ courier: true });
    await take(t);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);
    await act(t.courier!.auth, t.deliveryId, 'arrived').expect(200);
    await act(t.courier!.auth, t.deliveryId, 'picked-up').expect(200);

    const res = await cancel(support, t.orderId, {
      reasonCode: 'CUSTOMER_ASKED_SUPPORT',
      note: 'Too late, but the customer insists',
      inventory: 'RELEASE',
    });
    expect(errorOf(res)).toEqual([409, 'DELIVERY_ALREADY_PICKED_UP']);
    expect((await prisma.order.findUniqueOrThrow({ where: { id: t.orderId } })).status).toBe(
      'READY',
    );
    expect((await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } })).status).toBe(
      'PICKED_UP',
    );
    expect((await prisma.payment.findFirstOrThrow({ where: { orderId: t.orderId } })).status).toBe(
      'EXPECTED',
    );
    expect(await prisma.orderCancellation.count({ where: { orderId: t.orderId } })).toBe(0);
  });

  it('a cancellation racing the pickup: exactly one wins and the state matches it', async () => {
    const t = await accepted({ courier: true });
    await take(t);
    await act(t.courier!.auth, t.deliveryId, 'arrived').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(t.shop.owner, t.orderId, 'ready').expect(200);

    const [cancelled, picked] = await Promise.all([
      cancel(support, t.orderId, {
        reasonCode: 'OTHER',
        note: 'Race test',
        inventory: 'RELEASE',
      }),
      act(t.courier!.auth, t.deliveryId, 'picked-up'),
    ]);
    const winners = [cancelled.status, picked.status].filter((s) => s === 200);
    expect(winners).toHaveLength(1);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: t.orderId } });
    const delivery = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    if (cancelled.status === 200) {
      expect([order.status, delivery.status]).toEqual(['CANCELLED', 'CANCELLED']);
      expect(errorOf(picked)[0]).toBe(409);
    } else {
      expect([order.status, delivery.status]).toEqual(['READY', 'PICKED_UP']);
      expect(errorOf(cancelled)).toEqual([409, 'DELIVERY_ALREADY_PICKED_UP']);
    }
  });

  it('refusals: write-off before acceptance, a stale view, no permission, a bad body', async () => {
    const priced = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    const writeOff = await cancel(support, placed.orderId, {
      reasonCode: 'DUPLICATE_ORDER',
      note: 'Placed twice',
      inventory: 'WRITE_OFF',
    });
    expect(errorOf(writeOff)).toEqual([400, 'VALIDATION_FAILED']);
    const stale = await cancel(support, placed.orderId, {
      reasonCode: 'DUPLICATE_ORDER',
      note: 'Placed twice',
      inventory: 'RELEASE',
      expectedStatus: 'ACCEPTED',
    });
    expect(errorOf(stale)).toEqual([409, 'ORDER_STATE_CONFLICT']);
    const finance = await world.staff('FINANCE');
    for (const auth of [finance, placed.customer.auth, priced.shop.owner]) {
      const denied = await cancel(auth, placed.orderId, {
        reasonCode: 'OTHER',
        note: 'Not mine to cancel',
        inventory: 'RELEASE',
      });
      expect(denied.status).toBe(403);
    }
    const bad = await cancel(support, placed.orderId, {
      reasonCode: 'CUSTOMER_REQUEST', // the customer's own code, never staff's
      note: 'x',
      inventory: 'MAYBE',
    });
    expect(bad.status).toBe(400);
    // Before acceptance staff may cancel too (matrix row 6), releasing the stock.
    await cancel(support, placed.orderId, {
      reasonCode: 'DUPLICATE_ORDER',
      note: 'Placed twice',
      inventory: 'RELEASE',
    }).expect(200);
    expect(
      await prisma.orderCancellation.findUniqueOrThrow({ where: { orderId: placed.orderId } }),
    ).toMatchObject({ fromStatus: 'PLACED', deliveryId: null });
    const twice = await cancel(support, placed.orderId, {
      reasonCode: 'DUPLICATE_ORDER',
      note: 'Placed twice',
      inventory: 'RELEASE',
    });
    expect(errorOf(twice)).toEqual([409, 'ORDER_STATE_CONFLICT']);
  });

  it('the monitor: filters, reference and phone search, pages; contact only in the audited detail', async () => {
    const priced = await orders.pricedShop(ops);
    const placed: { orderId: string; orderNumber: string; customer: { phone: string } }[] = [];
    for (let i = 0; i < 3; i++) placed.push(await orders.placeOrder(priced.shop, priced.productId));
    const list = (query: string, auth = support) =>
      http().get(`/api/v1/admin/orders?storeId=${priced.shop.storeId}${query}`).set(auth);

    const all = await list('').expect(200);
    expect(all.body.data.items.map((o: { id: string }) => o.id)).toEqual(
      placed.map((p) => p.orderId).reverse(),
    );
    expect(JSON.stringify(all.body.data)).not.toMatch(/contactPhone|details|"phone"/);
    expect(all.body.data.items[0]).toMatchObject({
      status: 'PLACED',
      storeName: expect.any(String),
      deliveryStatus: null,
    });

    const firstPage = await list('&status=PLACED').expect(200);
    expect(firstPage.body.data.nextCursor).toBeNull();
    const paged = await http()
      .get(`/api/v1/admin/orders?storeId=${priced.shop.storeId}&cursor=${placed[2]!.orderId}`)
      .set(support)
      .expect(200);
    expect(paged.body.data.items.map((o: { id: string }) => o.id)).toEqual([
      placed[1]!.orderId,
      placed[0]!.orderId,
    ]);

    const found = async (q: string) =>
      (await list(`&q=${encodeURIComponent(q)}`).expect(200)).body.data.items.map(
        (o: { id: string }) => o.id,
      );
    const number = placed[1]!.orderNumber;
    expect(number).toMatch(/^[1-9]\d{7}$/);
    const arabic = number.replace(/\d/g, (d) => String.fromCharCode(0x0660 + Number(d)));
    const persian = number.replace(/\d/g, (d) => String.fromCharCode(0x06f0 + Number(d)));
    for (const q of [number, `#${number}`, arabic, `#${arabic}`, persian]) {
      expect(await found(q)).toEqual([placed[1]!.orderId]);
    }
    expect(all.body.data.items[1].orderNumber).toBe(number);
    // The search by the end of the id still works.
    expect(await found(`#${placed[1]!.orderId.slice(-6).toUpperCase()}`)).toEqual([
      placed[1]!.orderId,
    ]);
    // An unused number finds nothing.
    const unused = ['10000000', '10000001', '10000002', '10000003'].find(
      (n) => !placed.some((p) => p.orderNumber === n),
    )!;
    expect(await found(unused)).toEqual([]);
    const byPhone = await list(`&q=${encodeURIComponent(placed[0]!.customer.phone)}`).expect(200);
    expect(byPhone.body.data.items.map((o: { id: string }) => o.id)).toEqual([placed[0]!.orderId]);
    const nonsense = await list('&q=hello');
    expect(errorOf(nonsense)).toEqual([400, 'INVALID_SEARCH']);

    const detail = await http()
      .get(`/api/v1/admin/orders/${placed[0]!.orderId}`)
      .set(support)
      .expect(200);
    expect(detail.body.data).toMatchObject({
      id: placed[0]!.orderId,
      status: 'PLACED',
      address: { contactPhone: placed[0]!.customer.phone },
      history: [expect.objectContaining({ toStatus: 'PLACED' })],
      delivery: null,
      cancellation: null,
      canCancel: true,
      inventoryChoiceNeeded: false,
    });
    expect(
      await prisma.auditLog.count({
        where: { action: 'order.viewed', resourceId: placed[0]!.orderId },
      }),
    ).toBe(1);

    // Finance reads; customers, couriers and merchants do not.
    await list('', await world.staff('FINANCE')).expect(200);
    const customer = await world.customer();
    expect((await list('', customer.auth)).status).toBe(403);
    expect((await list('', priced.shop.owner)).status).toBe(403);
  });

  it('the database keeps the cancellation record append-only and complete (runtime role)', async () => {
    const priced = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await cancel(support, placed.orderId, {
      reasonCode: 'DUPLICATE_ORDER',
      note: 'Placed twice',
      inventory: 'RELEASE',
    }).expect(200);
    const row = await prisma.orderCancellation.findUniqueOrThrow({
      where: { orderId: placed.orderId },
    });
    await expect(
      prisma.$executeRaw`UPDATE order_cancellations SET note = 'changed' WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/permission denied/i);
    await expect(
      prisma.$executeRaw`DELETE FROM order_cancellations WHERE id = ${row.id}::uuid`,
    ).rejects.toThrow(/permission denied/i);
    // A write-off before acceptance, or a delivery status after pickup, cannot be recorded.
    const other = await orders.placeOrder(priced.shop, priced.productId);
    await expect(
      prisma.$executeRaw`INSERT INTO order_cancellations
        (id, order_id, from_status, actor_type, actor_id, reason_code, note,
         inventory_disposition, payment_consequence)
        VALUES (gen_random_uuid(), ${other.orderId}::uuid, 'PLACED', 'SUPPORT', ${row.actorId}::uuid,
                'OTHER', 'test', 'WRITTEN_OFF', 'CASH_VOIDED')`,
    ).rejects.toThrow(/check/i);
    await expect(
      prisma.$executeRaw`INSERT INTO order_cancellations
        (id, order_id, from_status, actor_type, actor_id, reason_code, note,
         inventory_disposition, payment_consequence, delivery_id, delivery_status)
        VALUES (gen_random_uuid(), ${other.orderId}::uuid, 'READY', 'SUPPORT', ${row.actorId}::uuid,
                'OTHER', 'test', 'RELEASED', 'CASH_VOIDED', gen_random_uuid(), 'PICKED_UP')`,
    ).rejects.toThrow(/check/i);
    await expect(
      prisma.$executeRaw`INSERT INTO order_cancellations
        (id, order_id, from_status, actor_type, actor_id, reason_code, note,
         inventory_disposition, payment_consequence)
        VALUES (gen_random_uuid(), ${other.orderId}::uuid, 'PLACED', 'SUPPORT', ${row.actorId}::uuid,
                'OTHER', NULL, 'RELEASED', 'CASH_VOIDED')`,
    ).rejects.toThrow(/null|check/i);
  });
});
