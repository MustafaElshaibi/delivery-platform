import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { CashReconciliationService } from '../../src/modules/delivery/application/cash-reconciliation.service.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PaymentsService } from '../../src/modules/payments/application/payments.service.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-011 (slice A), the money (D-011, D-012, D-014): the books follow the leg that
 * actually delivered. Every order is the approved worked example: 1,200.00 + 2 × 624.75 items
 * (2,449.50) + 650.00 delivery = 3,099.50, rounded to 3,100.00 YER in cash, commission 15 %
 * = 367.43.
 */
describe('Merchant couriers: cash and books (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let payments: PaymentsService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let couriers: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  let support: Auth;
  let finance: Auth;
  let financeB: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };

  /** N6 (settlement-lifecycle §3.1): the merchant holds the cash, the books record the platform's due. */
  const N6 = {
    'DEBIT merchant_receivable': 36793n,
    'CREDIT revenue_commission': 36743n,
    'CREDIT cash_rounding_result': 50n,
  };
  /** N1: a platform courier holds the cash, the delivery fee is platform revenue. */
  const N1 = {
    'DEBIT courier_cash_in_hand': 310000n,
    'CREDIT merchant_payable': 208207n,
    'CREDIT revenue_commission': 36743n,
    'CREDIT revenue_delivery_fee': 65000n,
    'CREDIT cash_rounding_result': 50n,
  };

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}, k = key()) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);

  type Mode = 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';

  /** A new market and shop: kofta 1,200.00, salad 624.75, fee 650.00, commission 15 %. */
  async function workedShop(mode: Mode) {
    const priced = await orders.pricedShop(ops);
    const rule = { scope: 'MARKET', scopeId: priced.geo.marketId, fixture: true };
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ ...rule, deliveryFeeMinor: '65000' })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({ ...rule, strategy: 'PERCENTAGE', rateBps: 1500 })
      .expect(201);
    const category = await http()
      .post(`/api/v1/merchant/stores/${priced.shop.storeId}/categories`)
      .set(priced.shop.owner)
      .send({ name: 'Sides' })
      .expect(201);
    const salad = await http()
      .post(`/api/v1/merchant/stores/${priced.shop.storeId}/products`)
      .set(priced.shop.owner)
      .send({ categoryId: category.body.data.id, name: 'Salad', priceMinor: '62475' })
      .expect(201);
    await couriers.setMode(ops, priced.shop.storeId, mode);
    return { ...priced, saladId: salad.body.data.id as string };
  }
  type Shop = Awaited<ReturnType<typeof workedShop>>;

  /** The order, accepted, with the search started and nothing else. */
  async function searching(shop: Shop) {
    const customer = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(customer.auth)
      .send({ storeId: shop.shop.storeId, productId: shop.saladId, quantity: 2 })
      .expect(201);
    const placed = await orders.placeOrder(shop.shop, shop.productId, { customer });
    await orders.merchant(shop.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    expect(d.expectedCashMinor).toBe(310000n);
    await dispatch.startDue(d.id);
    return { ...placed, deliveryId: d.id };
  }

  async function acceptPending(courier: { auth: Auth }, deliveryId: string) {
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
  }

  /** Accepted by `courier`, prepared, picked up and on its way. */
  async function departed(shop: Shop, courier: { auth: Auth }) {
    const t = await searching(shop);
    await acceptPending(courier, t.deliveryId);
    await orders.merchant(shop.shop.owner, t.orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, t.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, t.deliveryId, step).expect(200);
    }
    return t;
  }

  async function delivered(
    shop: Shop,
    courier: { auth: Auth },
    collected = 310000n,
    disputed = false,
  ) {
    const t = await departed(shop, courier);
    await act(courier.auth, t.deliveryId, 'delivered', {
      collectedMinor: collected.toString(),
      ...(disputed ? { disputed } : {}),
    }).expect(200);
    return t;
  }

  const paymentOf = (orderId: string) => prisma.payment.findFirstOrThrow({ where: { orderId } });

  /** The collection postings of an order's payment, one object of `side code` → amount each. */
  async function collectionPostings(orderId: string) {
    const payment = await paymentOf(orderId);
    const rows = await prisma.ledgerTransaction.findMany({
      where: { sourceType: 'payment', sourceId: payment.id },
      include: { entries: { include: { account: true } } },
    });
    return rows.map((t) => ({
      rule: t.ruleKey,
      lines: Object.fromEntries(
        t.entries.map((e) => [`${e.direction} ${e.account.code}`, e.amountMinor]),
      ),
    }));
  }

  /** Debits and credits of the whole market: the trial balance. */
  async function expectBalanced(marketId: string) {
    const rows = await prisma.$queryRaw<{ difference: string }[]>`
      SELECT coalesce(sum(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END), 0)::text
             AS difference
        FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
       WHERE a.market_id = ${marketId}::uuid`;
    expect(rows[0]!.difference).toBe('0');
  }

  const storeCourier = (shop: Shop) => couriers.merchantCourier(ops, shop.shop, { location: near });
  const platformCourier = (shop: Shop) =>
    world.courier(ops, shop.geo.cityId, { online: true, location: near });

  /** The courier holds no platform cash, earns nothing and appears in no courier-money view. */
  async function expectNoPlatformMoney(shop: Shop, courierId: string) {
    expect(await prisma.ledgerAccount.count({ where: { ownerId: courierId } })).toBe(0);
    expect(await payments.cashHeldBy(prisma, courierId, shop.geo.marketId)).toBe(0n);
    const view = await http()
      .get(`/api/v1/admin/couriers/${courierId}/cash`)
      .set(finance)
      .expect(200);
    expect(view.body.data).toMatchObject({
      collectedMinor: '0',
      handedInMinor: '0',
      heldMinor: '0',
      booksMinor: '0',
      openShortageMinor: '0',
      activeExpectedMinor: '0',
      exposureMinor: '0',
    });
    const handover = await http()
      .post(`/api/v1/admin/couriers/${courierId}/cash/handovers`)
      .set(finance)
      .send({
        // A merchant's cash (or an unknown id) is never accepted as the platform's.
        paymentIds: [
          (await prisma.payment.findFirst({ where: { collectedBy: courierId } }))?.id ??
            randomUUID(),
        ],
        amountMinor: '1000',
      });
    expect(handover.status).toBe(422);
    const close = await http()
      .post(`/api/v1/admin/couriers/${courierId}/cash/close`)
      .set(finance)
      .send({ countedMinor: '0', expectedHeldMinor: '0', reason: 'Nothing to close' });
    expect([close.status, close.body.error.code]).toEqual([422, 'NO_CASH_HELD']);
    const report = await http()
      .get(`/api/v1/admin/cash-reconciliation?marketId=${shop.geo.marketId}`)
      .set(finance)
      .expect(200);
    expect(JSON.stringify(report.body.data.rows)).not.toContain(courierId);
    await app.get(CashReconciliationService).runDaily(new Date(Date.now() + 2 * 86_400_000));
    expect(await prisma.courierCashReconciliation.count({ where: { courierId } })).toBe(0);
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    payments = app.get(PaymentsService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    couriers = merchantCouriers(world);
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    finance = await world.staff('FINANCE');
    financeB = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('store courier: exactly the N6 posting, merchant custody, nothing on the courier', async () => {
    const shop = await workedShop('STORE_ONLY');
    const own = await storeCourier(shop);
    const t = await departed(shop, own);
    // While on the way, the cash is not platform exposure either.
    const active = await http()
      .get(`/api/v1/admin/couriers/${own.userId}/cash`)
      .set(finance)
      .expect(200);
    expect([active.body.data.activeExpectedMinor, active.body.data.exposureMinor]).toEqual([
      '0',
      '0',
    ]);
    // Finance has no couriers.manage: the cash view itself says whose courier this is.
    const employer = await prisma.merchant.findUniqueOrThrow({
      where: { id: shop.shop.merchantId },
    });
    expect([active.body.data.kind, active.body.data.employerName]).toEqual([
      'MERCHANT',
      employer.name,
    ]);
    const k = key();
    await act(own.auth, t.deliveryId, 'delivered', { collectedMinor: '310000' }, k).expect(200);
    // A replayed request and a second attempt post nothing more.
    await act(own.auth, t.deliveryId, 'delivered', { collectedMinor: '310000' }, k).expect(200);
    const again = await act(own.auth, t.deliveryId, 'delivered', { collectedMinor: '310000' });
    expect(again.status).toBe(409);

    const payment = await paymentOf(t.orderId);
    expect(payment).toMatchObject({
      status: 'COLLECTED',
      cashCustody: 'MERCHANT',
      collectedBy: own.userId,
      collectedMinor: 310000n,
      collectionOutcome: 'EXACT',
    });
    expect(await collectionPostings(t.orderId)).toEqual([
      { rule: 'cash.delivery_collected.merchant_courier', lines: N6 },
    ]);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect([assignment.leg, assignment.payoutMinor]).toEqual(['STORE', null]);
    expect(await prisma.ledgerTransaction.count({ where: { sourceId: assignment.id } })).toBe(0);
    expect(await prisma.courierPayAddition.count({ where: { courierId: own.userId } })).toBe(0);
    const bonus = await http()
      .post(`/api/v1/admin/deliveries/${t.deliveryId}/courier-pay-additions`)
      .set(finance)
      .send({
        marketId: shop.geo.marketId,
        kind: 'BONUS',
        amountMinor: '7000',
        reason: 'Delivered in heavy rain',
      });
    expect([bonus.status, bonus.body.error.code]).toEqual([
      422,
      'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
    ]);
    // Nor by hand: a goodwill credit would make the platform owe a merchant's courier.
    const goodwill = await http()
      .post('/api/v1/admin/ledger/adjustments')
      .set(finance)
      .set('idempotency-key', randomUUID())
      .send({
        kind: 'COURIER_GOODWILL_CREDIT',
        marketId: shop.geo.marketId,
        partyId: own.userId,
        amountMinor: '7000',
        reason: 'Delivered in heavy rain',
      });
    expect([goodwill.status, goodwill.body.error.code]).toEqual([
      422,
      'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
    ]);
    const earnings = await http()
      .get(`/api/v1/courier/earnings?since=${new Date(Date.now() - 3_600_000).toISOString()}`)
      .set(own.auth)
      .expect(200);
    expect(earnings.body.data).toMatchObject({ count: 0, totalMinor: '0', additionsMinor: '0' });
    await expectNoPlatformMoney(shop, own.userId);
    await expectBalanced(shop.geo.marketId);
  });

  it('short, over and disputed store cash: reviewed with no ledger effect, four eyes, no platform refund', async () => {
    const shop = await workedShop('STORE_ONLY');
    const own = await storeCourier(shop);
    const short = await delivered(shop, own, 305000n);
    const over = await delivered(shop, own, 315000n);
    const disputed = await delivered(shop, own, 310000n, true);
    for (const t of [short, over, disputed]) {
      // The difference is between the courier and the merchant: the books do not move with it.
      expect(await collectionPostings(t.orderId)).toEqual([
        { rule: 'cash.delivery_collected.merchant_courier', lines: N6 },
      ]);
    }
    const rows = await prisma.cashDiscrepancy.findMany({
      where: { courierId: own.userId },
      orderBy: { createdAt: 'asc' },
    });
    expect(rows.map((r) => [r.kind, r.custody, r.differenceMinor, r.status])).toEqual([
      ['CUSTOMER_COLLECTION_SHORTAGE', 'MERCHANT', -5000n, 'OPEN'],
      ['OVERPAYMENT_KEPT', 'MERCHANT', 5000n, 'OPEN'],
      ['DISPUTED_COLLECTION', 'MERCHANT', 0n, 'OPEN'],
    ]);
    const posted = () => prisma.ledgerTransaction.count({ where: { marketId: shop.geo.marketId } });
    const before = await posted();
    const decide = (auth: Auth, id: string, step: string, body: object = {}) =>
      http().post(`/api/v1/admin/cash-discrepancies/${id}/${step}`).set(auth).send(body);
    for (const row of rows) {
      for (const resolution of ['COURIER_RESPONSIBLE', 'WRITE_OFF']) {
        const refused = await decide(finance, row.id, 'propose', {
          resolution,
          reason: 'Settle it in the books',
        });
        expect([refused.status, refused.body.error.code]).toEqual([422, 'CASH_HELD_BY_MERCHANT']);
      }
      await decide(finance, row.id, 'propose', {
        resolution: 'NO_LEDGER_EFFECT',
        reason: 'The merchant settles it with their courier',
      }).expect(200);
      const self = await decide(finance, row.id, 'approve');
      expect([self.status, self.body.error.code]).toEqual([403, 'FOUR_EYES_REQUIRED']);
      const approved = await decide(financeB, row.id, 'approve').expect(200);
      expect(approved.body.data).toMatchObject({
        status: 'RESOLVED',
        resolution: 'NO_LEDGER_EFFECT',
        custody: 'MERCHANT',
      });
    }
    expect(await posted()).toBe(before);
    const refund = await http()
      .post(`/api/v1/admin/orders/${over.orderId}/cash-refund-requests`)
      .set(support)
      .set('Idempotency-Key', key())
      .send({ amountMinor: '5000', note: 'Courier kept the change' });
    expect([refund.status, refund.body.error.code]).toEqual([409, 'CASH_HELD_BY_MERCHANT']);
    expect(await prisma.refundRequest.count({ where: { orderId: over.orderId } })).toBe(0);
    await expectNoPlatformMoney(shop, own.userId);
    await expectBalanced(shop.geo.marketId);
    // The database: a merchant difference closes only without ledger effect, and custody matches.
    await expect(
      prisma.$executeRaw`UPDATE cash_discrepancies SET custody = 'PLATFORM' WHERE id = ${rows[0]!.id}::uuid`,
    ).rejects.toThrow();
    const payment = await paymentOf(short.orderId);
    await expect(
      prisma.$executeRaw`UPDATE payments SET cash_custody = 'PLATFORM' WHERE id = ${payment.id}::uuid`,
    ).rejects.toThrow();
  });

  it('after fallback the platform courier delivers: N1 with the delivery fee, and pay', async () => {
    const shop = await workedShop('STORE_FIRST_THEN_PLATFORM');
    const platform = await platformCourier(shop);
    const t = await delivered(shop, platform);
    const payment = await paymentOf(t.orderId);
    expect([payment.cashCustody, payment.collectedBy]).toEqual(['PLATFORM', platform.userId]);
    expect(await collectionPostings(t.orderId)).toEqual([
      { rule: 'cash.delivery_collected.platform_courier', lines: N1 },
    ]);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: t.orderId } });
    expect([order.payableMinor, order.deliveryMode]).toEqual([
      310000n,
      'STORE_FIRST_THEN_PLATFORM',
    ]);
    const view = await http()
      .get(`/api/v1/admin/couriers/${platform.userId}/cash`)
      .set(finance)
      .expect(200);
    expect([view.body.data.heldMinor, view.body.data.booksMinor]).toEqual(['310000', '310000']);
    expect([view.body.data.kind, view.body.data.employerName]).toEqual(['PLATFORM', null]);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect([assignment.leg, assignment.payoutMinor]).toEqual(['PLATFORM', 60000n]);
    expect(
      await prisma.ledgerTransaction.count({
        where: { kind: 'courier.payout_accrued', sourceId: assignment.id },
      }),
    ).toBe(1);
    await expectBalanced(shop.geo.marketId);
  });

  it('a store at its debt limit: the platform courier collects, N1, and the debt goes down (D-074)', async () => {
    const shop = await workedShop('STORE_FIRST_THEN_PLATFORM');
    const own = await storeCourier(shop);
    const platform = await platformCourier(shop);
    await delivered(shop, own);
    const account = async () =>
      (
        await http()
          .get(`/api/v1/admin/merchants/${shop.shop.merchantId}/account`)
          .set(ops)
          .expect(200)
      ).body.data;
    expect((await account()).debtMinor).toBe('36793');
    await orders.setPolicy(finance, 'merchant.debt_limit', 'MARKET', shop.geo.marketId, {
      limit: { amountMinor: '36793', currency: 'YER' },
    });
    const t = await delivered(shop, platform);
    expect(await collectionPostings(t.orderId)).toEqual([
      { rule: 'cash.delivery_collected.platform_courier', lines: N1 },
    ]);
    expect(
      await prisma.deliveryFeeOwnershipChange.findMany({
        where: { deliveryId: t.deliveryId },
        select: { reason: true, deliveryFeeMinor: true },
      }),
    ).toEqual([{ reason: 'STORE_DEBT_LIMIT', deliveryFeeMinor: 65000n }]);
    // The store's sales on the platform leg are owed to it, which pays the debt down.
    expect((await account()).debtMinor).toBe('0');
    await expectBalanced(shop.geo.marketId);
  });

  it('delivered later by support: N6 on the store leg, N1 on the platform leg', async () => {
    const later = async (shop: Shop, courier: { auth: Auth }) => {
      const t = await departed(shop, courier);
      await act(courier.auth, t.deliveryId, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
      const incident = await prisma.deliveryIncident.findUniqueOrThrow({
        where: { deliveryId: t.deliveryId },
      });
      await http()
        .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
        .set(support)
        .send({
          resolution: 'DELIVERED_LATER_BY_SUPPORT',
          responsibleParty: 'CUSTOMER',
          note: 'Delivered after a second call',
          collectedMinor: '310000',
        })
        .expect(200);
      return t;
    };
    const storeShop = await workedShop('STORE_ONLY');
    const own = await storeCourier(storeShop);
    const a = await later(storeShop, own);
    expect((await paymentOf(a.orderId)).cashCustody).toBe('MERCHANT');
    expect(await collectionPostings(a.orderId)).toEqual([
      { rule: 'cash.delivery_collected.merchant_courier', lines: N6 },
    ]);
    await expectNoPlatformMoney(storeShop, own.userId);

    const platformShop = await workedShop('STORE_FIRST_THEN_PLATFORM');
    const platform = await platformCourier(platformShop);
    const b = await later(platformShop, platform);
    expect((await paymentOf(b.orderId)).cashCustody).toBe('PLATFORM');
    expect(await collectionPostings(b.orderId)).toEqual([
      { rule: 'cash.delivery_collected.platform_courier', lines: N1 },
    ]);
    await expectBalanced(storeShop.geo.marketId);
    await expectBalanced(platformShop.geo.marketId);
  });

  it('a store delivery cancelled by staff pays the courier nothing', async () => {
    const shop = await workedShop('STORE_ONLY');
    const own = await storeCourier(shop);
    const t = await searching(shop);
    await acceptPending(own, t.deliveryId);
    await http()
      .post(`/api/v1/admin/orders/${t.orderId}/cancel`)
      .set(support)
      .set('Idempotency-Key', key())
      .send({
        reasonCode: 'STORE_CANNOT_FULFIL',
        note: 'The store cannot prepare the order',
        inventory: 'RELEASE',
        expectedStatus: 'ACCEPTED',
      })
      .expect(200);
    const delivery = await prisma.delivery.findUniqueOrThrow({ where: { id: t.deliveryId } });
    expect([delivery.leg, delivery.status]).toEqual(['STORE', 'CANCELLED']);
    const assignment = await prisma.deliveryAssignment.findFirstOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    expect(assignment.payoutMinor).toBeNull();
    expect(await prisma.ledgerTransaction.count({ where: { sourceId: assignment.id } })).toBe(0);
    expect(await prisma.courierPayAddition.count({ where: { courierId: own.userId } })).toBe(0);
    expect(await collectionPostings(t.orderId)).toEqual([]);
    await expectNoPlatformMoney(shop, own.userId);
    await expectBalanced(shop.geo.marketId);
  });

  it('a failed store delivery pays the courier nothing', async () => {
    const shop = await workedShop('STORE_ONLY');
    const rule = { scope: 'MARKET', scopeId: shop.geo.marketId, fixture: true };
    for (const kind of ['FAILED_DELIVERY', 'RETURN_TRIP']) {
      await http()
        .post('/api/v1/admin/courier-addition-rules')
        .set(finance)
        .send({ ...rule, kind, fixedMinor: '3000' })
        .expect(201);
    }
    const own = await storeCourier(shop);
    const t = await departed(shop, own);
    await act(own.auth, t.deliveryId, 'failed', { cause: 'INCORRECT_ADDRESS' }).expect(200);
    await orders.merchant(shop.shop.owner, t.orderId, 'confirm-return').expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({
        resolution: 'RETURNED_TO_STORE',
        responsibleParty: 'CUSTOMER',
        note: 'Customer gave a wrong address',
      })
      .expect(200);
    const compensation = await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/compensation-proposals`)
      .set(finance)
      .send({ beneficiary: 'COURIER', amountMinor: '5000', reason: 'Trip made for nothing' });
    expect([compensation.status, compensation.body.error.code]).toEqual([
      422,
      'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
    ]);
    await expect(
      prisma.$executeRaw`INSERT INTO compensation_proposals (id, incident_id, beneficiary, beneficiary_id,
          market_id, currency, amount_minor, reason, proposed_by)
        SELECT ${randomUUID()}::uuid, ${incident.id}::uuid, 'COURIER', ${own.userId}::uuid,
               ${shop.geo.marketId}::uuid, 'YER', 1, 'raw', ${own.userId}::uuid`,
    ).rejects.toThrow(/merchant courier|store leg/i);
    expect(await prisma.courierPayAddition.count({ where: { courierId: own.userId } })).toBe(0);
    expect(await collectionPostings(t.orderId)).toEqual([]);
    expect((await paymentOf(t.orderId)).status).toBe('NOT_COLLECTED');
    await expectNoPlatformMoney(shop, own.userId);
  });

  it('merchant statement: the store-leg due is netted against platform-leg sales, and the fee moves are listed', async () => {
    const shop = await workedShop('STORE_FIRST_THEN_PLATFORM');
    const own = await storeCourier(shop);
    const platform = await platformCourier(shop);
    // Store courier delivers the first; declines the second, which goes to the platform.
    await delivered(shop, own);
    const second = await searching(shop);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: second.deliveryId, status: 'PENDING' },
    });
    await http().post(`/api/v1/courier/offers/${offer.id}/decline`).set(own.auth).expect(200);
    await acceptPending(platform, second.deliveryId);
    await orders.merchant(shop.shop.owner, second.orderId, 'start-preparing').expect(200);
    await orders.merchant(shop.shop.owner, second.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(platform.auth, second.deliveryId, step).expect(200);
    }
    await act(platform.auth, second.deliveryId, 'delivered', { collectedMinor: '310000' }).expect(
      200,
    );

    await new Promise((resolve) => setTimeout(resolve, 10));
    await app.get(StatementBuilderService).requestManualRun({
      marketId: shop.geo.marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const [statement] = await prisma.settlementStatement.findMany({
      where: { partyId: shop.shop.merchantId },
      omit: { periodStart: true },
    });
    const [submitter, approver] = [randomUUID(), randomUUID()];
    await prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'PENDING_APPROVAL', submitted_by = ${submitter}::uuid,
        submitted_at = now(), version = version + 1 WHERE id = ${statement!.id}::uuid`;
    await prisma.$executeRaw`
      UPDATE settlement_statements SET status = 'APPROVED', approved_by = ${approver}::uuid,
        approved_at = now(), approved_hash = content_hash, version = version + 1
      WHERE id = ${statement!.id}::uuid`;

    const detail = await http()
      .get(`/api/v1/merchant/merchants/${shop.shop.merchantId}/settlements/${statement!.id}`)
      .set(shop.shop.owner)
      .expect(200);
    // 2,082.07 owed to the merchant for the platform delivery − 367.93 owed by them for their own.
    expect(detail.body.data.statement).toMatchObject({
      netMinor: '171414',
      currency: 'YER',
    });
    expect(
      detail.body.data.lines
        .map((l: { accountCode: string; effectMinor: string }) => [l.accountCode, l.effectMinor])
        .sort(),
    ).toEqual([
      ['merchant_payable', '208207'],
      ['merchant_receivable', '-36793'],
    ]);
    const { orderNumber } = await prisma.order.findUniqueOrThrow({
      where: { id: second.orderId },
    });
    expect(detail.body.data.feeOwnershipChanges).toEqual([
      {
        orderId: second.orderId,
        orderNumber: String(orderNumber),
        deliveryFeeMinor: '65000',
        currency: 'YER',
        reason: 'STORE_LEG_DECLINED',
        changedAt: expect.any(String),
      },
    ]);
    await expectBalanced(shop.geo.marketId);
  });
});
