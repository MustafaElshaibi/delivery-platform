import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import {
  CASH_KINDS,
  CashPostingsService,
  PaymentsService,
} from '../../src/modules/payments/payments.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-PAY-CASH-003 (D-012, D-013; payments-and-settlements.md §4.1, §4.5): every cash delivery is
 * recorded in the books in its own transaction, once, balanced, with what the courier actually
 * kept; courier pay accrues at delivery; handovers move cash to the platform; the books agree with
 * the cash recorded on payments and handovers. Development posting rules (no accountant review).
 */
describe('Cash custody postings (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let postings: CashPostingsService;
  let payments: PaymentsService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let finance: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}, k = key()) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);

  /** Own market and shop (fixture pay 600.00 YER), one online courier with the delivery, en route. */
  async function enRoute(extra: { payoutMinor?: string } = {}) {
    const priced = await orders.pricedShop(ops);
    if (extra.payoutMinor !== undefined) {
      await http()
        .post('/api/v1/admin/courier-payout-rules')
        .set(finance)
        .send({
          scope: 'MARKET',
          scopeId: priced.geo.marketId,
          strategy: 'FIXED',
          baseMinor: extra.payoutMinor,
          fixture: true,
        })
        .expect(201);
    }
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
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
      await act(courier.auth, delivery.id, step).expect(200);
    }
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    return { ...priced, ...placed, courier, deliveryId: delivery.id, order };
  }

  /** The ledger transaction of a kind for a source, with its lines by account code. */
  async function posting(kind: string, sourceId: string) {
    const rows = await prisma.ledgerTransaction.findMany({
      where: { kind, sourceId },
      include: { entries: { include: { account: true } } },
    });
    if (rows.length !== 1) return { count: rows.length, lines: {} as Record<string, bigint> };
    const t = rows[0]!;
    const lines: Record<string, bigint> = {};
    let dr = 0n;
    let cr = 0n;
    for (const e of t.entries) {
      lines[`${e.direction === 'DEBIT' ? 'Dr' : 'Cr'} ${e.account.code}`] = e.amountMinor;
      if (e.direction === 'DEBIT') dr += e.amountMinor;
      else cr += e.amountMinor;
      expect(e.account.marketId).toBe(t.marketId);
    }
    expect(dr).toBe(cr);
    return { count: 1, lines, transaction: t };
  }

  const paymentOf = (orderId: string) =>
    prisma.payment.findFirstOrThrow({ where: { orderId, method: 'CASH' } });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    postings = app.get(CashPostingsService);
    payments = app.get(PaymentsService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('exact collection: cash in hand, merchant owed, revenue, and the courier pay, once', async () => {
    const t = await enRoute();
    const o = t.order;
    const R = o.payableMinor;
    const k = key();
    await act(
      t.courier.auth,
      t.deliveryId,
      'delivered',
      { collectedMinor: R.toString() },
      k,
    ).expect(200);
    const payment = await paymentOf(t.orderId);
    const p = await posting(CASH_KINDS.delivered, payment.id);
    expect(p.count).toBe(1);
    const expected: Record<string, bigint> = {
      'Dr courier_cash_in_hand': R,
      'Cr merchant_payable': o.commissionBaseMinor - o.commissionMinor,
      'Cr revenue_commission': o.commissionMinor,
      'Cr revenue_delivery_fee': o.deliveryFeeMinor,
    };
    if (o.cashRoundingMinor > 0n) expected['Cr cash_rounding_result'] = o.cashRoundingMinor;
    if (o.cashRoundingMinor < 0n) expected['Dr cash_rounding_result'] = -o.cashRoundingMinor;
    expect(p.lines).toEqual(expected);
    // The fixture order: 1 200.00 YER item + 500.00 YER fee, 10 % commission.
    expect(p.lines['Cr merchant_payable']).toBe(108000n);
    expect(p.lines['Cr revenue_commission']).toBe(12000n);
    expect(p.lines['Cr revenue_delivery_fee']).toBe(50000n);
    expect(p.transaction!.marketId).toBe(t.geo.marketId);
    const owner = p.transaction!.entries.find((e) => e.account.code === 'merchant_payable');
    expect(owner?.account.ownerId).toBe(t.shop.merchantId);

    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'COMPLETED' },
    });
    const pay = await posting(CASH_KINDS.payout, assignment.id);
    expect(pay.lines).toEqual({ 'Dr expense_courier_cost': 60000n, 'Cr courier_payable': 60000n });

    // A replay of the same request posts nothing new.
    await act(
      t.courier.auth,
      t.deliveryId,
      'delivered',
      { collectedMinor: R.toString() },
      k,
    ).expect(200);
    expect(
      await prisma.ledgerTransaction.count({
        where: { sourceId: { in: [payment.id, assignment.id] } },
      }),
    ).toBe(2);
  });

  it('short, over and disputed collections: the courier holds what was kept, the rest in suspense', async () => {
    const short = await enRoute();
    const R = short.order.payableMinor;
    await act(short.courier.auth, short.deliveryId, 'delivered', {
      collectedMinor: (R - 10000n).toString(),
    }).expect(200);
    const s = await posting(CASH_KINDS.delivered, (await paymentOf(short.orderId)).id);
    expect(s.lines['Dr courier_cash_in_hand']).toBe(R - 10000n);
    expect(s.lines['Dr cash_collection_suspense']).toBe(10000n);

    const over = await enRoute();
    await act(over.courier.auth, over.deliveryId, 'delivered', {
      collectedMinor: (R + 5000n).toString(),
    }).expect(200);
    const v = await posting(CASH_KINDS.delivered, (await paymentOf(over.orderId)).id);
    expect(v.lines['Dr courier_cash_in_hand']).toBe(R + 5000n);
    expect(v.lines['Cr cash_overpayment_suspense']).toBe(5000n);

    // Disputed with the full amount kept: nothing to hold in suspense; the dispute is recorded.
    const disputed = await enRoute();
    await act(disputed.courier.auth, disputed.deliveryId, 'delivered', {
      collectedMinor: R.toString(),
      disputed: true,
    }).expect(200);
    const d = await posting(CASH_KINDS.delivered, (await paymentOf(disputed.orderId)).id);
    expect(d.lines['Dr courier_cash_in_hand']).toBe(R);
    expect(Object.keys(d.lines).some((k) => k.includes('suspense'))).toBe(false);
    expect(d.transaction!.metadata).toMatchObject({ outcome: 'DISPUTED', disputed: true });
  });

  it('zero pay posts no accrual; the delivery still completes', async () => {
    const t = await enRoute({ payoutMinor: '0' });
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: t.order.payableMinor.toString(),
    }).expect(200);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId, status: 'COMPLETED' },
    });
    expect(assignment.payoutMinor).toBe(0n);
    expect((await posting(CASH_KINDS.payout, assignment.id)).count).toBe(0);
    expect((await posting(CASH_KINDS.delivered, (await paymentOf(t.orderId)).id)).count).toBe(1);
  });

  it('handovers move cash to the platform; the books agree with payments and handovers', async () => {
    const t = await enRoute();
    const R = t.order.payableMinor;
    await act(t.courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: (R - 2000n).toString(),
    }).expect(200);
    const handover = await http()
      .post(`/api/v1/admin/couriers/${t.courier.userId}/cash/handovers`)
      .set(finance)
      .send({
        paymentIds: [(await paymentOf(t.orderId)).id],
        amountMinor: '100000',
        allowPartlyCoveredOrder: true,
        note: 'Receipt 7',
      })
      .expect(200);
    const row = await prisma.courierCashHandover.findFirstOrThrow({
      where: { courierId: t.courier.userId },
      orderBy: { createdAt: 'desc' },
    });
    const h = await posting(CASH_KINDS.handover, row.id);
    expect(h.lines).toEqual({ 'Dr platform_cash': 100000n, 'Cr courier_cash_in_hand': 100000n });
    expect(handover.body.data).toBeDefined();

    const held = (await payments.cashSummary(prisma, t.courier.userId, t.geo.marketId)).heldMinor;
    expect(held).toBe(R - 2000n - 100000n);
    expect(await postings.courierCashInBooks(t.courier.userId, t.geo.marketId, 'YER')).toBe(held);
  });

  it('a failed delivery records nothing in the books (payments §4.6)', async () => {
    const t = await enRoute();
    await act(t.courier.auth, t.deliveryId, 'failed', {
      cause: 'SAFETY_INCIDENT',
      note: 'Road closed',
    }).expect(200);
    const payment = await paymentOf(t.orderId);
    expect(payment.status).toBe('EXPECTED');
    expect(await prisma.ledgerTransaction.count({ where: { sourceId: payment.id } })).toBe(0);
  });
});
