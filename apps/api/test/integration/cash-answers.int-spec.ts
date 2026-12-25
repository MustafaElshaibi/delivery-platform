import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-PAY-CASH-005 (D-074g, D-074f): the customer's answer about the recorded cash, Finance's look
 * at disagreements, the note the customer will pay with and the courier's own change. None of it
 * changes the books. Development values; no accountant review.
 */
describe('Customer cash answers, pays-with and own change (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let couriers: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  let finance: Auth;
  let financeB: Auth;
  let support: Auth;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /** A cash order of 1,700.00 YER with a courier at the given shop, on the way. */
  async function enRoute(
    shop = priced,
    customer?: Awaited<ReturnType<typeof world.customer>>,
    courierOf = () => world.courier(ops, shop.geo.cityId, { online: true, location: near }),
  ) {
    const courier = await courierOf();
    const placed = await orders.placeOrder(shop.shop, shop.productId, { customer });
    await orders.merchant(shop.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING', courierId: courier.userId },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(shop.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, delivery.id, step).expect(200);
    }
    return { ...placed, courier, deliveryId: delivery.id };
  }

  /** Delivered with `collected` minor units recorded (due: 170000). */
  async function delivered(collected: bigint, disputed = false) {
    const shop = await orders.pricedShop(ops);
    const t = await enRoute(shop);
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: collected.toString(),
      ...(disputed ? { disputed } : {}),
    }).expect(200);
    return { ...t, shop };
  }

  const orderOf = async (auth: Auth, id: string) =>
    (await http().get(`/api/v1/orders/${id}`).set(auth).expect(200)).body.data;

  const answer = (auth: Auth, orderId: string, body: object, k = key()) =>
    http()
      .post(`/api/v1/orders/${orderId}/cash-answer`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);

  const books = () =>
    prisma.ledgerTransaction.findMany({ select: { id: true }, orderBy: { id: 'asc' } });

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
    couriers = merchantCouriers(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
    financeB = await world.staff('FINANCE');
    support = await world.staff('SUPPORT');
    priced = await orders.pricedShop(ops);
  });

  afterAll(async () => {
    await app.close();
  });

  it('exact cash: CORRECT once, replayed by key, refused twice; the books never move', async () => {
    const t = await delivered(170000n);
    const before = await orderOf(t.customer.auth, t.orderId);
    expect(before.cashCheck).toMatchObject({
      dueMinor: '170000',
      recordedMinor: '170000',
      differenceMinor: '0',
      answer: null,
      canAnswer: true,
    });
    const ledger = await books();
    const seen = { recordedMinor: '170000' };
    const refused = await answer(t.customer.auth, t.orderId, { ...seen, answer: 'TIP' });
    expect([refused.status, refused.body.error.code]).toEqual([422, 'CASH_ANSWER_NO_EXTRA']);
    const k = key();
    const first = await answer(t.customer.auth, t.orderId, { ...seen, answer: 'CORRECT' }, k);
    expect(first.status).toBe(200);
    expect(first.body.data.cashCheck).toMatchObject({ answer: 'CORRECT', canAnswer: false });
    const replay = await answer(t.customer.auth, t.orderId, { ...seen, answer: 'CORRECT' }, k);
    expect(replay.status).toBe(200);
    expect(replay.headers['idempotent-replayed']).toBe('true');
    const again = await answer(t.customer.auth, t.orderId, {
      ...seen,
      answer: 'WRONG',
      customerAmountMinor: '1',
    });
    expect([again.status, again.body.error.code]).toEqual([409, 'CASH_ALREADY_ANSWERED']);
    expect(await prisma.customerCashAnswer.count({ where: { orderId: t.orderId } })).toBe(1);
    expect(await books()).toEqual(ledger);
    // Append-only in the database too.
    await expect(
      prisma.customerCashAnswer.updateMany({
        where: { orderId: t.orderId },
        data: { answer: 'CORRECT' },
      }),
    ).rejects.toThrow();
  });

  it('over: CORRECT is not offered; TIP is the whole difference; NOT_TIP stays for Finance', async () => {
    const tip = await delivered(180000n);
    const ledger = await books();
    const seen = { recordedMinor: '180000' };
    const alone = await answer(tip.customer.auth, tip.orderId, { ...seen, answer: 'CORRECT' });
    expect([alone.status, alone.body.error.code]).toEqual([422, 'CASH_ANSWER_EXTRA_UNNAMED']);
    const said = await answer(tip.customer.auth, tip.orderId, { ...seen, answer: 'TIP' });
    expect(said.body.data.cashCheck).toMatchObject({ answer: 'TIP', tipAmountMinor: '10000' });
    expect(await books()).toEqual(ledger);
    // The overpayment difference stays open for review exactly as before.
    expect(
      await prisma.cashDiscrepancy.count({
        where: { kind: 'OVERPAYMENT_KEPT', status: 'OPEN', courierId: tip.courier.userId },
      }),
    ).toBe(1);

    const not = await delivered(180000n);
    const res = await answer(not.customer.auth, not.orderId, { ...seen, answer: 'NOT_TIP' });
    expect(res.body.data.cashCheck).toMatchObject({ answer: 'NOT_TIP', tipAmountMinor: null });
  });

  it('short and disputed: CORRECT or WRONG with the own amount; a stale screen is 409', async () => {
    const short = await delivered(160000n);
    const stale = await answer(short.customer.auth, short.orderId, {
      answer: 'CORRECT',
      recordedMinor: '170000',
    });
    expect([stale.status, stale.body.error.code]).toEqual([409, 'CASH_ANSWER_AMOUNT_CHANGED']);
    const same = await answer(short.customer.auth, short.orderId, {
      answer: 'WRONG',
      recordedMinor: '160000',
      customerAmountMinor: '160000',
    });
    expect(same.body.error.code).toBe('CASH_ANSWER_AMOUNT_INVALID');
    const ok = await answer(short.customer.auth, short.orderId, {
      answer: 'WRONG',
      recordedMinor: '160000',
      customerAmountMinor: '170000',
    });
    expect(ok.body.data.cashCheck).toMatchObject({
      answer: 'WRONG',
      customerAmountMinor: '170000',
    });

    const disputed = await delivered(170000n, true);
    const nothing = await answer(disputed.customer.auth, disputed.orderId, {
      answer: 'WRONG',
      recordedMinor: '170000',
      customerAmountMinor: '0',
    });
    expect(nothing.status).toBe(200);
  });

  it('another customer, not yet delivered, cancelled and late are refused', async () => {
    const t = await delivered(170000n);
    const other = await world.customer();
    const body = { answer: 'CORRECT', recordedMinor: '170000' };
    await answer(other.auth, t.orderId, body).expect(404);

    const open = await orders.placeOrder(priced.shop, priced.productId);
    const early = await answer(open.customer.auth, open.orderId, body);
    expect([early.status, early.body.error.code]).toEqual([409, 'CASH_ANSWER_NOT_AVAILABLE']);
    await http()
      .post(`/api/v1/orders/${open.orderId}/cancel`)
      .set(open.customer.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const voided = await answer(open.customer.auth, open.orderId, body);
    expect(voided.body.error.code).toBe('CASH_ANSWER_NOT_AVAILABLE');
    expect((await orderOf(open.customer.auth, open.orderId)).cashCheck).toBeNull();

    await prisma.payment.updateMany({
      where: { orderId: t.orderId },
      data: { collectedAt: new Date(Date.now() - 73 * 3_600_000) },
    });
    expect((await orderOf(t.customer.auth, t.orderId)).cashCheck.canAnswer).toBe(false);
    const late = await answer(t.customer.auth, t.orderId, body);
    expect([late.status, late.body.error.code]).toEqual([409, 'CASH_ANSWER_CLOSED']);
    // The window is a policy: a longer one opens it again.
    await orders.setPolicy(finance, 'payments.cash_answer', 'MARKET', t.shop.geo.marketId, {
      hours: 96,
    });
    await answer(t.customer.auth, t.orderId, body).expect(200);
  });

  it("a merchant courier's cash can be answered; Finance sees whose it is", async () => {
    const shop = await orders.pricedShop(ops);
    await couriers.setMode(ops, shop.shop.storeId, 'STORE_ONLY');
    const t = await enRoute(shop, undefined, () =>
      couriers.merchantCourier(ops, shop.shop, { location: near }),
    );
    await act(t.courier.auth, t.deliveryId, 'delivered', { collectedMinor: '180000' }).expect(200);
    await answer(t.customer.auth, t.orderId, {
      answer: 'NOT_TIP',
      recordedMinor: '180000',
    }).expect(200);
    const list = await http()
      .get(`/api/v1/admin/cash-answers?marketId=${shop.geo.marketId}&reviewed=false`)
      .set(finance)
      .expect(200);
    expect(list.body.data).toEqual([
      expect.objectContaining({
        orderId: t.orderId,
        custody: 'MERCHANT',
        courierId: t.courier.userId,
        answer: 'NOT_TIP',
        dueMinor: '170000',
        recordedMinor: '180000',
        needsReview: true,
        reviewedAt: null,
      }),
    ]);
  });

  it('review: permission, a note, once; audited; no money moves', async () => {
    const t = await delivered(160000n);
    await answer(t.customer.auth, t.orderId, {
      answer: 'WRONG',
      recordedMinor: '160000',
      customerAmountMinor: '170000',
    }).expect(200);
    const agreed = await delivered(170000n);
    await answer(agreed.customer.auth, agreed.orderId, {
      answer: 'CORRECT',
      recordedMinor: '170000',
    }).expect(200);
    const listPath = `/api/v1/admin/cash-answers?marketId=${t.shop.geo.marketId}`;
    const row = (await http().get(listPath).set(finance).expect(200)).body.data[0];
    expect(row).toMatchObject({ answer: 'WRONG', custody: 'PLATFORM', currency: 'YER' });
    await http().get(listPath).set(t.customer.auth).expect(403);
    const review = (auth: Auth, id: string, note: string) =>
      http().post(`/api/v1/admin/cash-answers/${id}/review`).set(auth).send({ note });
    const ledger = await books();
    await review(ops, row.id, 'Called the customer').expect(403);
    await review(finance, row.id, 'no').expect(400);
    const done = await review(finance, row.id, 'Called the customer').expect(200);
    expect(done.body.data).toMatchObject({
      reviewNote: 'Called the customer',
      reviewedByName: 'FINANCE',
    });
    const twice = await review(finance, row.id, 'Again');
    expect([twice.status, twice.body.error.code]).toEqual([409, 'CASH_ANSWER_ALREADY_REVIEWED']);
    const waiting = await http().get(`${listPath}&reviewed=false`).set(finance).expect(200);
    expect(waiting.body.data).toEqual([]);
    const reviewed = await http().get(`${listPath}&reviewed=true`).set(finance).expect(200);
    expect(reviewed.body.data).toHaveLength(1);
    const correct = await prisma.customerCashAnswer.findFirstOrThrow({
      where: { orderId: agreed.orderId },
    });
    const needless = await review(finance, correct.id, 'Nothing to check');
    expect(needless.body.error.code).toBe('CASH_ANSWER_NEEDS_NO_REVIEW');
    expect(
      await prisma.auditLog.count({
        where: { action: 'cash.customer_answer_reviewed', resourceId: row.id },
      }),
    ).toBe(1);
    expect(await books()).toEqual(ledger);
  });

  /** An order with 100.00 YER over, handed in, and a proposed refund of it. */
  async function overpaidWithProposal() {
    const t = await delivered(180000n);
    await http()
      .post(`/api/v1/admin/couriers/${t.courier.userId}/cash/close`)
      .set(finance)
      .set('Idempotency-Key', key())
      .send({ countedMinor: '180000', expectedHeldMinor: '180000' })
      .expect(200);
    const proposed = await http()
      .post(`/api/v1/admin/orders/${t.orderId}/cash-refund-requests`)
      .set(support)
      .set('Idempotency-Key', key())
      .send({ amountMinor: '10000', note: 'Courier kept the change' })
      .expect(201);
    const approve = () =>
      http()
        .post(`/api/v1/admin/refund-requests/${proposed.body.data.id as string}/approve`)
        .set(financeB)
        .set('Idempotency-Key', key())
        .send({ expectedVersion: 0 });
    const tip = () =>
      answer(t.customer.auth, t.orderId, { answer: 'TIP', recordedMinor: '180000' });
    return { ...t, approve, tip };
  }

  const reserved = async (orderId: string) =>
    (await prisma.payment.findFirstOrThrow({ where: { orderId } })).refundReservedMinor;

  it('a refund of the extra refuses TIP; TIP first does not block the refund', async () => {
    const back = await overpaidWithProposal();
    // A proposal alone reserves nothing.
    expect((await orderOf(back.customer.auth, back.orderId)).cashCheck.canTip).toBe(true);
    await back.approve().expect(200);
    expect((await orderOf(back.customer.auth, back.orderId)).cashCheck).toMatchObject({
      canAnswer: true,
      canTip: false,
    });
    const refused = await back.tip();
    expect([refused.status, refused.body.error.code]).toEqual([409, 'CASH_ANSWER_TIP_REFUNDED']);
    await answer(back.customer.auth, back.orderId, {
      answer: 'NOT_TIP',
      recordedMinor: '180000',
    }).expect(200);

    const tipped = await overpaidWithProposal();
    await tipped.tip().expect(200);
    await tipped.approve().expect(200);
    expect(await reserved(tipped.orderId)).toBe(10000n);
  });

  it('TIP waits for a refund that holds the payment, then is refused', async () => {
    const t = await overpaidWithProposal();
    const order = t.orderId;
    let release!: () => void;
    const held = new Promise<void>((resolve) => (release = resolve));
    let locked!: () => void;
    const isLocked = new Promise<void>((resolve) => (locked = resolve));
    // Stands for a refund in flight: the same locks in the same order, then the reservation.
    const refund = prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT id FROM orders WHERE id = ${order}::uuid FOR UPDATE`;
        await tx.$queryRaw`SELECT id FROM payments WHERE order_id = ${order}::uuid FOR UPDATE`;
        locked();
        await held;
        await tx.$executeRaw`
          UPDATE payments SET refund_reserved_minor = 10000 WHERE order_id = ${order}::uuid`;
      },
      { timeout: 20_000 },
    );
    await isLocked;
    let answered = false;
    const tip = t.tip().then((r) => {
      answered = true;
      return r;
    });
    await new Promise((resolve) => setTimeout(resolve, 500));
    expect(answered).toBe(false);
    release();
    await refund;
    expect((await tip).body.error.code).toBe('CASH_ANSWER_TIP_REFUNDED');
    expect(await prisma.customerCashAnswer.count({ where: { orderId: order } })).toBe(0);
  });

  it('TIP and the refund approval at the same time: the refund passes, TIP only if first', async () => {
    for (let i = 0; i < 3; i++) {
      const t = await overpaidWithProposal();
      const [tip, approved] = await Promise.all([t.tip(), t.approve()]);
      expect(approved.status).toBe(200);
      expect(await reserved(t.orderId)).toBe(10000n);
      const rows = await prisma.customerCashAnswer.count({ where: { orderId: t.orderId } });
      if (tip.status === 200) expect(rows).toBe(1);
      else {
        expect([tip.status, tip.body.error.code]).toEqual([409, 'CASH_ANSWER_TIP_REFUNDED']);
        expect(rows).toBe(0);
      }
    }
  });

  it('pays-with: not below the total, shown with the change on the offer and the delivery, and after an amendment', async () => {
    const shop = await orders.pricedShop(ops);
    const customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: shop.shop.storeId, productId: shop.productId, quantity: 2 })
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
          marketId: shop.geo.marketId,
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
    const place = (customerPaysWithMinor: string) =>
      http()
        .post('/api/v1/orders')
        .set(customer.auth)
        .set('Idempotency-Key', key())
        .send({ quoteId, addressId, paymentMethod: 'CASH', customerPaysWithMinor });
    const low = await place('289999');
    expect([low.status, low.body.error.code]).toEqual([422, 'PAYS_WITH_TOO_LOW']);
    const high = await place('1000000000000001');
    expect(high.body.error.code).toBe('PAYS_WITH_TOO_HIGH');
    await place('12.5').expect(400);

    const courier = await world.courier(ops, shop.geo.cityId, { online: true, location: near });
    const placed = await place('300000').expect(201);
    expect(placed.body.data.customerPaysWithMinor).toBe('300000');
    const orderId = placed.body.data.id as string;
    await orders.merchant(shop.shop.owner, orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await http().get('/api/v1/courier/offers/current').set(courier.auth).expect(200);
    expect(offer.body.data).toMatchObject({
      cashToCollectMinor: '290000',
      customerPaysWithMinor: '300000',
      changeNeededMinor: '10000',
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.body.data.offerId}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(courier.auth)
      .expect(200);
    expect(current.body.data.changeNeededMinor).toBe('10000');
    expect(JSON.stringify(current.body.data)).not.toContain('cashCheck');
  });

  it.each([
    ['a typed amount', '300000', false, '300000', '160000'],
    ['the exact amount', '230000', true, '140000', '0'],
  ])('pays-with follows an amendment that lowers: %s', async (_, chosen, exact, shown, change) => {
    const shop = await orders.pricedShop(ops);
    const grocery = await world.merchantWithStore(ops, shop.geo, { kind: 'GROCERY' });
    const category = await http()
      .post(`/api/v1/merchant/stores/${grocery.storeId}/categories`)
      .set(grocery.owner)
      .send({ name: 'Grocery' })
      .expect(201);
    const productId = (
      await http()
        .post(`/api/v1/merchant/stores/${grocery.storeId}/products`)
        .set(grocery.owner)
        .send({ categoryId: category.body.data.id, name: 'Milk pack', priceMinor: '90000' })
        .expect(201)
    ).body.data.id as string;
    const stock = await http()
      .get(`/api/v1/merchant/stores/${grocery.storeId}/inventory`)
      .set(grocery.owner)
      .expect(200);
    await http()
      .post(
        `/api/v1/merchant/stores/${grocery.storeId}/inventory/${stock.body.data[0].itemId as string}/adjust`,
      )
      .set(grocery.owner)
      .send({ onHand: 50, reason: 'Delivery received' })
      .expect(201);
    const placed = await orders.placeOrder(grocery, productId, {
      quantity: 2,
      missingItemsPolicy: 'REMOVE_AND_CONTINUE',
      paysWithMinor: chosen,
    });
    const item = await prisma.orderItem.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await orders
      .merchant(grocery.owner, placed.orderId, 'unavailable-items', {
        expectedStatus: 'PLACED',
        items: [{ orderItemId: item.id, unavailableQuantity: 1 }],
      })
      .expect(200);
    const courier = await world.courier(ops, shop.geo.cityId, { online: true, location: near });
    await orders.merchant(grocery.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    expect(delivery.expectedCashMinor).toBe(140000n);
    await dispatch.startDue(delivery.id);
    const offer = await http().get('/api/v1/courier/offers/current').set(courier.auth).expect(200);
    expect(offer.body.data).toMatchObject({
      cashToCollectMinor: '140000',
      customerPaysWithMinor: shown,
      changeNeededMinor: change,
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.body.data.offerId as string}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const current = await http()
      .get('/api/v1/courier/deliveries/current')
      .set(courier.auth)
      .expect(200);
    expect(current.body.data).toMatchObject({
      customerPaysWithMinor: shown,
      changeNeededMinor: change,
    });
    expect(await orderOf(placed.customer.auth, placed.orderId)).toMatchObject({
      customerPaysExact: exact,
    });
  });

  it('own change: off until set, capped, latest wins, platform couriers only, never cash held', async () => {
    const shop = await orders.pricedShop(ops);
    const courier = await world.courier(ops, shop.geo.cityId);
    const declare = (auth: Auth, amountMinor: string) =>
      http().post('/api/v1/courier/me/own-change').set(auth).send({ amountMinor });
    const mine = async (auth: Auth) =>
      (await http().get('/api/v1/courier/me/own-change').set(auth).expect(200)).body.data;
    expect(await mine(courier.auth)).toBeNull();
    const off = await declare(courier.auth, '1000');
    expect([off.status, off.body.error.code]).toEqual([422, 'OWN_CHANGE_NOT_ENABLED']);

    await orders.setPolicy(finance, 'courier.own_change', 'MARKET', shop.geo.marketId, {
      maximum: { amountMinor: '500000', currency: 'YER' },
    });
    expect(await mine(courier.auth)).toMatchObject({ maximumMinor: '500000', declaredMinor: null });
    const over = await declare(courier.auth, '500001');
    expect(over.body.error.code).toBe('OWN_CHANGE_TOO_HIGH');
    await declare(courier.auth, '500000').expect(200);
    await declare(courier.auth, '0').expect(200);
    await declare(courier.auth, '200000').expect(200);
    expect(await mine(courier.auth)).toMatchObject({ declaredMinor: '200000' });
    const admin = await http()
      .get(`/api/v1/admin/couriers/${courier.userId}/own-change`)
      .set(finance)
      .expect(200);
    expect(admin.body.data).toMatchObject({ declaredMinor: '200000', currency: 'YER' });
    const cash = await http()
      .get(`/api/v1/admin/couriers/${courier.userId}/cash`)
      .set(finance)
      .expect(200);
    expect(cash.body.data).toMatchObject({ heldMinor: '0', exposureMinor: '0', booksMinor: '0' });
    await expect(
      prisma.courierOwnChangeDeclaration.deleteMany({ where: { courierId: courier.userId } }),
    ).rejects.toThrow();

    const theirs = await couriers.merchantCourier(ops, shop.shop);
    expect(await mine(theirs.auth)).toBeNull();
    const refused = await declare(theirs.auth, '1000');
    expect(refused.body.error.code).toBe('OWN_CHANGE_PLATFORM_ONLY');
  });
});
