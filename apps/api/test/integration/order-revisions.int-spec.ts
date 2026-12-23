import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { revisionLines } from '../../src/modules/ordering/domain/order-revision.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderRevisions } from '../../src/modules/ordering/application/order-revisions.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';

describe('D-015 approved order revisions (real PostgreSQL)', () => {
  let app: INestApplication;
  let db: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let grocery: { storeId: string; owner: Auth };
  let other: { storeId: string; owner: Auth };
  let productId: string;
  let stockId: string;
  let marketId: string;
  let ops: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const action = (auth: Auth, id: string, itemId: string, quantity: number, k = key()) =>
    http()
      .post(`/api/v1/merchant/orders/${id}/unavailable-items`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send({
        expectedStatus: 'PLACED',
        items: [{ orderItemId: itemId, unavailableQuantity: quantity }],
      });

  async function place(policy: 'REMOVE_AND_CONTINUE' | 'CANCEL_ORDER' | 'ASK_ME', quantity = 2) {
    const customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: grocery.storeId, productId, quantity })
      .expect(201);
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
    const quoteId = (
      await http()
        .post('/api/v1/checkout/quote')
        .set(customer.auth)
        .send({ addressId, paymentMethod: 'CASH' })
        .expect(201)
    ).body.data.quoteId as string;
    const placed = await http()
      .post('/api/v1/orders')
      .set(customer.auth)
      .set('Idempotency-Key', key())
      .send({ quoteId, addressId, paymentMethod: 'CASH', missingItemsPolicy: policy })
      .expect(201);
    const id = placed.body.data.id as string;
    const itemId = (await db.orderItem.findFirstOrThrow({ where: { orderId: id } })).id;
    return { id, itemId, customer, confirmed: placed.body.data.totals.payableMinor as string };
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
    const finance = await world.staff('FINANCE');
    const geo = await world.geography(ops);
    marketId = geo.marketId;
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope: 'MARKET', scopeId: marketId, deliveryFeeMinor: '50000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1000,
        fixture: true,
      })
      .expect(201);
    await world.marketCashLimit(finance, marketId);
    grocery = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    other = await world.merchantWithStore(ops, geo, { kind: 'GROCERY' });
    const cat = await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/categories`)
      .set(grocery.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    productId = (
      await http()
        .post(`/api/v1/merchant/stores/${grocery.storeId}/products`)
        .set(grocery.owner)
        .send({ categoryId: cat.body.data.id, name: 'Milk pack', priceMinor: '90000' })
        .expect(201)
    ).body.data.id as string;
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    stockId = stock.body.data.find((r: { productId: string }) => r.productId === productId)
      .itemId as string;
    await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/inventory/${stockId}/adjust`)
      .set(grocery.owner)
      .send({ onHand: 100, reason: 'Delivery received' })
      .expect(201);
  });
  afterAll(async () => {
    await app.close();
  });

  it('revises quantities, reservations and cash atomically; replays and projects effective views', async () => {
    const { id, itemId, customer, confirmed } = await place('REMOVE_AND_CONTINUE');
    const before = (await db.inventoryItem.findUniqueOrThrow({ where: { id: stockId } })).reserved;
    const k = key();
    const first = await action(grocery.owner, id, itemId, 1, k).expect(200);
    const replay = await action(grocery.owner, id, itemId, 1, k).expect(200);
    expect(replay.body.data).toEqual(first.body.data);
    const revision = await db.orderRevision.findFirstOrThrow({ where: { orderId: id } });
    expect(revision.revisionNumber).toBe(1);
    expect(revision.payableMinor).toBeLessThanOrEqual(BigInt(confirmed));
    expect((await db.order.findUniqueOrThrow({ where: { id } })).payableMinor).toBe(
      BigInt(confirmed),
    );
    expect((await db.orderItem.findUniqueOrThrow({ where: { id: itemId } })).quantity).toBe(2);
    expect(
      await db.orderStatusHistory.count({
        where: { orderId: id, reasonCode: 'UNAVAILABLE_ITEMS_REMOVED' },
      }),
    ).toBe(1);
    expect(
      await db.outboxMessage.count({ where: { aggregateId: id, eventType: 'order.revised' } }),
    ).toBe(1);
    expect((await db.inventoryItem.findUniqueOrThrow({ where: { id: stockId } })).reserved).toBe(
      before - 1,
    );
    expect((await db.payment.findFirstOrThrow({ where: { orderId: id } })).expectedMinor).toBe(
      revision.payableMinor,
    );
    const own = await http().get(`/api/v1/orders/${id}`).set(customer.auth).expect(200);
    expect(own.body.data.items[0].quantity).toBe(1);
    expect(own.body.data.confirmedPayableMinor).toBe(confirmed);
    expect(own.body.data.totals.payableMinor).toBe(revision.payableMinor.toString());
    const merchant = await http()
      .get(`/api/v1/merchant/orders/${id}`)
      .set(grocery.owner)
      .expect(200);
    expect(merchant.body.data.items[0].quantity).toBe(1);
    const customerList = await http().get('/api/v1/orders').set(customer.auth).expect(200);
    expect(customerList.body.data.find((o: { id: string }) => o.id === id)).toMatchObject({
      payableMinor: revision.payableMinor.toString(),
      confirmedPayableMinor: confirmed,
    });
    const merchantList = await http()
      .get(`/api/v1/merchant/orders?storeId=${grocery.storeId}`)
      .set(grocery.owner)
      .expect(200);
    expect(merchantList.body.data.find((o: { id: string }) => o.id === id)).toMatchObject({
      itemCount: 1,
      payableMinor: revision.payableMinor.toString(),
      confirmedPayableMinor: confirmed,
    });
    await expect(
      db.$executeRaw`UPDATE order_revisions SET reason_code = 'X' WHERE id = ${revision.id}::uuid`,
    ).rejects.toThrow();
    await expect(
      db.orderRevision.create({
        data: {
          ...revision,
          lines: revisionLines(revision.lines).map((line) => ({
            orderItemId: line.orderItemId,
            quantity: line.quantity,
            lineTotalMinor: line.lineTotalMinor,
          })),
          id: randomUUID(),
          revisionNumber: 2,
          payableMinor: BigInt(confirmed) + 1n,
        },
      }),
    ).rejects.toThrow();
  });

  it.each([
    ['CANCEL_ORDER', 1, 'UNAVAILABLE_CANCEL_POLICY'],
    ['REMOVE_AND_CONTINUE', 2, 'UNAVAILABLE_NOTHING_REMAINS'],
  ] as const)('%s cancels with %s units unavailable', async (policy, quantity, reason) => {
    const { id, itemId } = await place(policy);
    await action(grocery.owner, id, itemId, quantity).expect(200);
    const order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe('CANCELLED');
    expect(order.closedReason).toBe(reason);
    expect((await db.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe('VOIDED');
    expect(await db.inventoryReservation.count({ where: { orderId: id, status: 'ACTIVE' } })).toBe(
      0,
    );
  });

  it('cancels when the remaining items fail the minimum order', async () => {
    const { id, itemId } = await place('REMOVE_AND_CONTINUE');
    await db.store.update({
      where: { id: grocery.storeId },
      data: { minimumOrderMinor: 100000n },
    });
    try {
      await action(grocery.owner, id, itemId, 1).expect(200);
      const order = await db.order.findUniqueOrThrow({ where: { id } });
      expect(order.status).toBe('CANCELLED');
      expect(order.closedReason).toBe('UNAVAILABLE_MINIMUM_NOT_MET');
      expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(0);
      expect((await db.payment.findFirstOrThrow({ where: { orderId: id } })).status).toBe('VOIDED');
    } finally {
      await db.store.update({
        where: { id: grocery.storeId },
        data: { minimumOrderMinor: null },
      });
    }
  });

  it('serializes acceptance against unavailability; stale status loses', async () => {
    const { id, itemId } = await place('REMOVE_AND_CONTINUE');
    const [accept, revise] = await Promise.all([
      http()
        .post(`/api/v1/merchant/orders/${id}/accept`)
        .set(grocery.owner)
        .set('Idempotency-Key', key())
        .send({ expectedStatus: 'PLACED' }),
      action(grocery.owner, id, itemId, 1),
    ]);
    expect([accept.status, revise.status].sort()).toEqual([200, 409]);
    const order = await db.order.findUniqueOrThrow({ where: { id } });
    expect(order.status).toBe(accept.status === 200 ? 'ACCEPTED' : 'PLACED');
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(
      revise.status === 200 ? 1 : 0,
    );
    if (accept.status === 200) {
      expect((await action(grocery.owner, id, itemId, 1).expect(409)).body.error.code).toBe(
        'ORDER_STATE_CONFLICT',
      );
    }
  });

  it('refuses ASK_ME, cross-merchant, customer role, stale status and late requests', async () => {
    const ask = await place('ASK_ME');
    expect((await action(grocery.owner, ask.id, ask.itemId, 1).expect(409)).body.error.code).toBe(
      'AMENDMENT_POLICY_NOT_CONFIGURED',
    );
    const order = await place('REMOVE_AND_CONTINUE');
    await action(other.owner, order.id, order.itemId, 1).expect(404);
    await action(order.customer.auth, order.id, order.itemId, 1).expect(403);
    await http()
      .post(`/api/v1/merchant/orders/${order.id}/unavailable-items`)
      .set(grocery.owner)
      .set('Idempotency-Key', key())
      .send({
        expectedStatus: 'ACCEPTED',
        items: [{ orderItemId: order.itemId, unavailableQuantity: 1 }],
      })
      .expect(409);
    await db.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${order.id}::uuid`;
    expect(
      (await action(grocery.owner, order.id, order.itemId, 1).expect(409)).body.error.code,
    ).toBe('ACCEPTANCE_DEADLINE_PASSED');
  });

  async function configureAmendments(onExpiry: 'CANCEL' | 'REMOVE_AND_CONTINUE' = 'CANCEL') {
    const path = `/api/v1/admin/policies/ordering.amendments/scopes/MARKET?subjectId=${marketId}`;
    const view = await http().get(path).set(ops).expect(200);
    await http()
      .put(path)
      .set(ops)
      .send({
        value: { responseSeconds: 30, onExpiry },
        reason: 'Amendment integration test',
        expectedRevision: view.body.data.revision,
      })
      .expect(200);
  }

  it('requires an explicit market amendment policy and validates its bounds', async () => {
    const path = `/api/v1/admin/policies/ordering.amendments/scopes/MARKET?subjectId=${marketId}`;
    const view = await http().get(path).set(ops).expect(200);
    expect(view.body.data.effective).toBeNull();
    await http()
      .put(path)
      .set(ops)
      .send({
        value: { responseSeconds: 10, onExpiry: 'CANCEL' },
        reason: 'Invalid amendment deadline',
        expectedRevision: view.body.data.revision,
      })
      .expect(400);
  });

  it('creates one pending ASK_ME proposal, blocks acceptance and applies approval once', async () => {
    await configureAmendments();
    const { id, itemId, customer, confirmed } = await place('ASK_ME');
    const first = await action(grocery.owner, id, itemId, 1).expect(200);
    expect(first.body.data.to).toBe('PLACED');
    const proposal = await db.orderAmendment.findFirstOrThrow({ where: { orderId: id } });
    expect(proposal.status).toBe('PENDING');
    expect(proposal.payableMinor).toBeLessThanOrEqual(BigInt(confirmed));
    const own = await http().get(`/api/v1/orders/${id}`).set(customer.auth).expect(200);
    expect(own.body.data.pendingAmendment).toMatchObject({ id: proposal.id, onExpiry: 'CANCEL' });
    expect(own.body.data.customerStatus).toBe('ACTION_REQUIRED');
    const list = await http().get('/api/v1/orders').set(customer.auth).expect(200);
    expect(list.body.data.find((o: { id: string }) => o.id === id).customerStatus).toBe(
      'ACTION_REQUIRED',
    );
    expect((await action(grocery.owner, id, itemId, 1).expect(409)).body.error.code).toBe(
      'AMENDMENT_PENDING',
    );
    expect(
      (
        await http()
          .post(`/api/v1/merchant/orders/${id}/accept`)
          .set(grocery.owner)
          .set('Idempotency-Key', key())
          .send({ expectedStatus: 'PLACED' })
          .expect(409)
      ).body.error.code,
    ).toBe('AMENDMENT_PENDING');
    // Another customer can neither decide it (T-SEC-001); the owner does so below.
    const stranger = await world.customer();
    for (const decision of ['approve', 'decline']) {
      await http()
        .post(`/api/v1/orders/${id}/amendment/${decision}`)
        .set(stranger.auth)
        .set('Idempotency-Key', key())
        .send({ expectedStatus: 'PLACED' })
        .expect(404);
    }
    await http()
      .post(`/api/v1/orders/${id}/amendment/approve`)
      .set(customer.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' })
      .expect(200);
    expect((await db.orderAmendment.findUniqueOrThrow({ where: { id: proposal.id } })).status).toBe(
      'APPROVED',
    );
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(1);
    expect(
      (
        await http()
          .post(`/api/v1/orders/${id}/amendment/approve`)
          .set(customer.auth)
          .set('Idempotency-Key', key())
          .send({ expectedStatus: 'PLACED' })
          .expect(409)
      ).body.error.code,
    ).toBe('AMENDMENT_NOT_PENDING');
  });

  it('answers only the proposal the customer was shown, and replays with the same key', async () => {
    await configureAmendments('REMOVE_AND_CONTINUE');
    const { id, itemId, customer } = await place('ASK_ME', 3);
    const answer = (decision: 'approve' | 'decline', amendmentId: string, k = key()) =>
      http()
        .post(`/api/v1/orders/${id}/amendment/${decision}`)
        .set(customer.auth)
        .set('Idempotency-Key', k)
        .send({ expectedStatus: 'PLACED', amendmentId });
    const pendingId = async () =>
      (await db.orderAmendment.findFirstOrThrow({ where: { orderId: id, status: 'PENDING' } })).id;
    await action(grocery.owner, id, itemId, 1).expect(200);
    const first = await pendingId();
    const view = await http().get(`/api/v1/orders/${id}`).set(customer.auth).expect(200);
    expect(view.body.data.pendingAmendment.onExpiry).toBe('REMOVE_AND_CONTINUE');
    await answer('approve', 'not-a-uuid').expect(400);

    const firstKey = key();
    const accepted = await answer('approve', first, firstKey).expect(200);
    const replay = await answer('approve', first, firstKey).expect(200);
    expect(replay.body.data).toEqual(accepted.body.data);
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(1);

    await action(grocery.owner, id, itemId, 1).expect(200);
    const second = await pendingId();
    expect(second).not.toBe(first);
    // The same key with another proposal id is another request, not a replay.
    expect((await answer('approve', second, firstKey).expect(422)).body.error.code).toBe(
      'IDEMPOTENCY_KEY_REUSED',
    );
    const before = await db.order.findUniqueOrThrow({ where: { id } });
    for (const decision of ['approve', 'decline'] as const) {
      for (const wrong of [first, randomUUID()]) {
        expect((await answer(decision, wrong).expect(409)).body.error.code).toBe(
          'AMENDMENT_CHANGED',
        );
      }
    }
    const after = await db.order.findUniqueOrThrow({ where: { id } });
    expect([after.status, after.version]).toEqual([before.status, before.version]);
    expect(await pendingId()).toBe(second);
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(1);

    const stranger = await world.customer();
    await http()
      .post(`/api/v1/orders/${id}/amendment/approve`)
      .set(stranger.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED', amendmentId: second })
      .expect(404);
    await answer('approve', second).expect(200);
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(2);
  });

  it('decline and order expiry each close the amendment in the order transaction', async () => {
    await configureAmendments('CANCEL');
    const declined = await place('ASK_ME');
    await action(grocery.owner, declined.id, declined.itemId, 1).expect(200);
    await http()
      .post(`/api/v1/orders/${declined.id}/amendment/decline`)
      .set(declined.customer.auth)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' })
      .expect(200);
    expect((await db.order.findUniqueOrThrow({ where: { id: declined.id } })).closedReason).toBe(
      'AMENDMENT_DECLINED',
    );
    const expired = await place('ASK_ME');
    await action(grocery.owner, expired.id, expired.itemId, 1).expect(200);
    await db.$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${expired.id}::uuid`;
    await http()
      .post(`/api/v1/merchant/orders/${expired.id}/accept`)
      .set(grocery.owner)
      .set('Idempotency-Key', key())
      .send({ expectedStatus: 'PLACED' })
      .expect(409);
    expect(await app.get(OrderLifecycle).expireDue()).toBeGreaterThan(0);
    expect(
      (await db.orderAmendment.findFirstOrThrow({ where: { orderId: expired.id } })).status,
    ).toBe('EXPIRED');
    expect((await db.order.findUniqueOrThrow({ where: { id: expired.id } })).closedReason).toBe(
      'ACCEPTANCE_TIMEOUT',
    );
  });

  it('serializes concurrent customer decisions so exactly one wins', async () => {
    await configureAmendments();
    const { id, itemId, customer } = await place('ASK_ME');
    await action(grocery.owner, id, itemId, 1).expect(200);
    const respond = (decision: 'approve' | 'decline') =>
      http()
        .post(`/api/v1/orders/${id}/amendment/${decision}`)
        .set(customer.auth)
        .set('Idempotency-Key', key())
        .send({ expectedStatus: 'PLACED' });
    const [approve, decline] = await Promise.all([respond('approve'), respond('decline')]);
    expect([approve.status, decline.status].sort()).toEqual([200, 409]);
    const amendment = await db.orderAmendment.findFirstOrThrow({ where: { orderId: id } });
    expect(amendment.status).toBe(approve.status === 200 ? 'APPROVED' : 'DECLINED');
    expect(await db.orderRevision.count({ where: { orderId: id } })).toBe(
      approve.status === 200 ? 1 : 0,
    );
  });

  it('expires proposals by the database clock and applies each snapshotted market action', async () => {
    await configureAmendments('CANCEL');
    const cancel = await place('ASK_ME');
    await action(grocery.owner, cancel.id, cancel.itemId, 1).expect(200);
    await configureAmendments('REMOVE_AND_CONTINUE');
    const proceed = await place('ASK_ME');
    await action(grocery.owner, proceed.id, proceed.itemId, 1).expect(200);
    await new Promise((resolve) => setTimeout(resolve, 31_000));
    expect(await app.get(OrderRevisions).expireDue()).toBeGreaterThanOrEqual(2);
    expect((await db.order.findUniqueOrThrow({ where: { id: cancel.id } })).closedReason).toBe(
      'AMENDMENT_RESPONSE_TIMEOUT',
    );
    expect(
      (await db.orderAmendment.findFirstOrThrow({ where: { orderId: cancel.id } })).status,
    ).toBe('EXPIRED');
    expect((await db.order.findUniqueOrThrow({ where: { id: proceed.id } })).status).toBe('PLACED');
    expect(await db.orderRevision.count({ where: { orderId: proceed.id } })).toBe(1);
  }, 45_000);
});
