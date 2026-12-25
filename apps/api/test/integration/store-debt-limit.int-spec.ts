import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { LedgerService } from '../../src/modules/ledger/ledger.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * The store debt limit (D-074): a store with its own couriers keeps the cash and owes the
 * commission; at the limit, orders its couriers would collect stop. The debt is put in the books
 * directly here; merchant-couriers-money.int-spec.ts has it built by real deliveries.
 */
describe('Store debt limit (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ledger: LedgerService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let couriers: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  let finance: Auth;
  const http = () => world.http();
  const NEUTRAL = 'This store cannot take orders right now.';

  type Mode = 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  type Priced = Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    ledger = app.get(LedgerService);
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
  });

  afterAll(async () => {
    await app.close();
  });

  async function shopIn(mode: Mode) {
    const priced = await orders.pricedShop(ops);
    const courier =
      mode === 'PLATFORM_ONLY'
        ? null
        : await couriers.merchantCourier(ops, priced.shop, { location: CRATER });
    if (mode !== 'PLATFORM_ONLY') await couriers.setMode(ops, priced.shop.storeId, mode);
    return { ...priced, courier };
  }

  /** A posting on the merchant's account: what it owes (receivable) or is owed (payable). */
  async function book(
    marketId: string,
    merchantId: string,
    account: 'merchant_receivable' | 'merchant_payable',
    amountMinor: bigint,
    sign: 'more' | 'less' = 'more',
  ) {
    await prisma.$transaction(async (tx) => {
      const ensure = (code: string, ownerId: string | null, normalSide: 'DEBIT' | 'CREDIT') =>
        ledger.ensureAccount(tx, {
          code,
          ownerType: ownerId ? 'MERCHANT' : 'PLATFORM',
          ownerId,
          marketId,
          currency: 'YER',
          normalSide,
        });
      const debitNormal = account === 'merchant_receivable';
      const own = await ensure(account, merchantId, debitNormal ? 'DEBIT' : 'CREDIT');
      const cash = await ensure('platform_cash', null, 'DEBIT');
      const debitOwn = debitNormal === (sign === 'more');
      await ledger.post(tx, {
        kind: 'test.debt',
        sourceType: 'store_debt_test',
        sourceId: randomUUID(),
        marketId,
        lines: [
          {
            accountId: debitOwn ? own.id : cash.id,
            direction: 'DEBIT',
            currency: 'YER',
            amountMinor,
          },
          {
            accountId: debitOwn ? cash.id : own.id,
            direction: 'CREDIT',
            currency: 'YER',
            amountMinor,
          },
        ],
      });
    });
  }
  const owe = (p: Priced, amount: bigint) =>
    book(p.geo.marketId, p.shop.merchantId, 'merchant_receivable', amount);

  const limit = (
    amountMinor: string | null,
    scope: 'MARKET' | 'MERCHANT',
    subjectId: string,
    warnAtPercent?: number,
  ) =>
    orders.setPolicy(
      finance,
      'merchant.debt_limit',
      scope,
      subjectId,
      amountMinor === null
        ? null
        : {
            limit: { amountMinor, currency: 'YER' },
            ...(warnAtPercent ? { warnAtPercent } : {}),
          },
    );

  async function shopper(p: Priced) {
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: p.shop.storeId, productId: p.productId, quantity: 1 })
      .expect(201);
    const addressId = (
      await http()
        .post('/api/v1/me/addresses')
        .set(c.auth)
        .send({
          label: 'Home',
          region: 'Aden',
          city: 'Aden',
          district: 'Crater',
          details: 'Crater, near the old market',
          location: CRATER,
          marketId: p.geo.marketId,
        })
        .expect(201)
    ).body.data.id as string;
    const quote = () =>
      http().post('/api/v1/checkout/quote').set(c.auth).send({ addressId, paymentMethod: 'CASH' });
    const order = (quoteId: string) =>
      http()
        .post('/api/v1/orders')
        .set(c.auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ quoteId, addressId, paymentMethod: 'CASH' });
    return { quote, order };
  }

  const quoteOutcome = async (p: Priced) => {
    const res = await (await shopper(p)).quote();
    return res.status === 201 ? 'OK' : (res.body.error.code as string);
  };

  const adminAccount = async (merchantId: string) =>
    (await http().get(`/api/v1/admin/merchants/${merchantId}/account`).set(ops).expect(200)).body
      .data;

  async function searching(p: Priced) {
    const placed = await orders.placeOrder(p.shop, p.productId, {});
    await orders.merchant(p.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    return prisma.delivery.findUniqueOrThrow({
      where: { id: d.id },
      include: { offers: true },
    });
  }

  it('without a limit nothing is refused, and the views say there is none', async () => {
    const p = await shopIn('STORE_ONLY');
    await owe(p, 10_000_000n);
    expect(await quoteOutcome(p)).toBe('OK');
    expect(await adminAccount(p.shop.merchantId)).toEqual({
      currency: 'YER',
      exponent: 2,
      debtMinor: '10000000',
      limitMinor: null,
      warnAtPercent: null,
      state: 'NO_LIMIT',
      limitScope: null,
      usesOwnCouriers: true,
    });
  });

  it('STORE_ONLY: refused at the limit, not just below it, at quote and at order', async () => {
    const p = await shopIn('STORE_ONLY');
    await limit('50000', 'MARKET', p.geo.marketId);
    await owe(p, 49_999n);
    const c = await shopper(p);
    const quoted = await c.quote().expect(201);
    expect(await adminAccount(p.shop.merchantId)).toMatchObject({
      state: 'WARNING',
      warnAtPercent: 80,
      limitScope: 'MARKET',
    });
    await owe(p, 1n);
    const atLimit = await c.order(quoted.body.data.quoteId as string);
    expect([atLimit.status, atLimit.body.error.code]).toEqual([422, 'STORE_NOT_TAKING_ORDERS']);
    const refused = await c.quote();
    expect([refused.status, refused.body.error.code, refused.body.error.message]).toEqual([
      422,
      'STORE_NOT_TAKING_ORDERS',
      NEUTRAL,
    ]);
    // Nothing about the account reaches the customer.
    expect(JSON.stringify(refused.body.error)).not.toMatch(/debt|limit|50000/i);
  });

  it('a raised limit, the store’s own limit, a payment and money owed to it unblock', async () => {
    const p = await shopIn('STORE_ONLY');
    await limit('1000', 'MARKET', p.geo.marketId);
    await owe(p, 1_000n);
    expect(await quoteOutcome(p)).toBe('STORE_NOT_TAKING_ORDERS');

    await limit('1001', 'MARKET', p.geo.marketId);
    expect(await quoteOutcome(p)).toBe('OK');

    await limit('1000', 'MARKET', p.geo.marketId);
    await limit('2000', 'MERCHANT', p.shop.merchantId);
    expect(await quoteOutcome(p)).toBe('OK');
    expect(await adminAccount(p.shop.merchantId)).toMatchObject({
      limitMinor: '2000',
      limitScope: 'MERCHANT',
      state: 'OK',
    });
    await limit(null, 'MERCHANT', p.shop.merchantId);
    expect(await quoteOutcome(p)).toBe('STORE_NOT_TAKING_ORDERS');

    // The store pays one: what it owes goes down.
    await book(p.geo.marketId, p.shop.merchantId, 'merchant_receivable', 1n, 'less');
    expect(await quoteOutcome(p)).toBe('OK');
    await owe(p, 1n);
    expect(await quoteOutcome(p)).toBe('STORE_NOT_TAKING_ORDERS');

    // What the platform owes the store is set against it.
    await book(p.geo.marketId, p.shop.merchantId, 'merchant_payable', 1n);
    expect(await quoteOutcome(p)).toBe('OK');
    await book(p.geo.marketId, p.shop.merchantId, 'merchant_payable', 5_000n);
    expect((await adminAccount(p.shop.merchantId)).debtMinor).toBe('0');
  });

  it('two markets do not mix', async () => {
    const a = await shopIn('STORE_ONLY');
    const b = await shopIn('STORE_ONLY');
    await limit('1000', 'MARKET', a.geo.marketId);
    // Postings of merchant A's id in another market's books, and B's debt, are not A's.
    await book(b.geo.marketId, a.shop.merchantId, 'merchant_receivable', 5_000n);
    await owe(b, 5_000n);
    expect((await adminAccount(a.shop.merchantId)).debtMinor).toBe('0');
    expect(await quoteOutcome(a)).toBe('OK');
    // A's limit is A's market's: B has none.
    expect(await quoteOutcome(b)).toBe('OK');
    expect((await adminAccount(b.shop.merchantId)).state).toBe('NO_LIMIT');
  });

  it('refuses a store limit in another currency', async () => {
    const p = await shopIn('STORE_ONLY');
    const path = `/api/v1/admin/policies/merchant.debt_limit/scopes/MERCHANT?subjectId=${p.shop.merchantId}`;
    const res = await http()
      .put(path)
      .set(finance)
      .send({
        value: { limit: { amountMinor: '10', currency: 'SAR' } },
        reason: 'Wrong currency',
        expectedRevision: 0,
      });
    expect(res.status).toBeGreaterThanOrEqual(400);
  });

  it('STORE_FIRST: orders go on, the platform courier collects instead of the store’s', async () => {
    const p = await shopIn('STORE_FIRST_THEN_PLATFORM');
    const platform = await world.courier(ops, p.geo.cityId, { online: true, location: CRATER });
    await limit('1000', 'MARKET', p.geo.marketId);

    await owe(p, 999n);
    const below = await searching(p);
    expect([below.leg, below.offers.map((o) => o.courierId)]).toEqual([
      'STORE',
      [p.courier!.userId],
    ]);
    await prisma.$executeRaw`UPDATE delivery_offers SET status = 'WITHDRAWN', responded_at = now()
      WHERE delivery_id = ${below.id}::uuid`;

    await owe(p, 1n);
    const over = await searching(p);
    expect([over.leg, over.offers.map((o) => [o.courierId, o.leg])]).toEqual([
      'PLATFORM',
      [[platform.userId, 'PLATFORM']],
    ]);
    const changes = await prisma.deliveryFeeOwnershipChange.findMany({
      where: { deliveryId: over.id },
    });
    expect(changes.map((c) => c.reason)).toEqual(['STORE_DEBT_LIMIT']);
  });

  it('STORE_FIRST without platform couriers for cash is refused like STORE_ONLY', async () => {
    const p = await shopIn('STORE_FIRST_THEN_PLATFORM');
    await limit('1000', 'MARKET', p.geo.marketId);
    await owe(p, 1_000n);
    await orders.setPolicy(finance, 'courier.cash_limit', 'MARKET', p.geo.marketId, null);
    expect(await quoteOutcome(p)).toBe('STORE_NOT_TAKING_ORDERS');
  });

  it('PLATFORM_ONLY is not affected, and orders already placed stay as they are', async () => {
    const platformShop = await shopIn('PLATFORM_ONLY');
    await limit('1000', 'MARKET', platformShop.geo.marketId);
    await owe(platformShop, 5_000n);
    expect(await quoteOutcome(platformShop)).toBe('OK');

    const p = await shopIn('STORE_ONLY');
    await limit('1000', 'MARKET', p.geo.marketId);
    const placed = await orders.placeOrder(p.shop, p.productId, {});
    await owe(p, 1_000n);
    await orders.merchant(p.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offers = await prisma.deliveryOffer.findMany({ where: { deliveryId: d.id } });
    expect(offers.map((o) => [o.courierId, o.leg])).toEqual([[p.courier!.userId, 'STORE']]);
  });

  it('Finance lists who owes, per market, the largest debt first', async () => {
    const small = await shopIn('STORE_ONLY');
    const large = await world.merchantWithStore(ops, small.geo);
    const elsewhere = await shopIn('STORE_ONLY');
    const list = async (marketId: string) =>
      (await http().get(`/api/v1/admin/store-debts?marketId=${marketId}`).set(finance).expect(200))
        .body.data;

    await owe(small, 500n);
    await book(small.geo.marketId, large.merchantId, 'merchant_receivable', 900n);
    await owe(elsewhere, 7_000n);
    expect(await list(small.geo.marketId)).toMatchObject({
      currency: 'YER',
      marketLimitMinor: null,
      total: 2,
      items: [
        { merchantId: large.merchantId, debtMinor: '900', state: 'NO_LIMIT' },
        { merchantId: small.shop.merchantId, debtMinor: '500', state: 'NO_LIMIT' },
      ],
    });

    await limit('600', 'MARKET', small.geo.marketId);
    await limit('5000', 'MERCHANT', large.merchantId);
    const limited = await list(small.geo.marketId);
    expect(limited.marketLimitMinor).toBe('600');
    expect(limited.items).toMatchObject([
      { limitMinor: '5000', limitScope: 'MERCHANT', state: 'OK', usesOwnCouriers: false },
      { limitMinor: '600', limitScope: 'MARKET', state: 'WARNING', usesOwnCouriers: true },
    ]);
    expect(limited.items.every((i: { name: string }) => i.name.length > 0)).toBe(true);

    // A store that has paid, or is owed money, is not listed; the other market keeps its own.
    await book(small.geo.marketId, small.shop.merchantId, 'merchant_payable', 500n);
    expect((await list(small.geo.marketId)).total).toBe(1);
    expect((await list(elsewhere.geo.marketId)).items).toMatchObject([
      { merchantId: elsewhere.shop.merchantId, debtMinor: '7000' },
    ]);
    await http()
      .get(`/api/v1/admin/store-debts?marketId=${small.geo.marketId}`)
      .set(ops)
      .expect(403);
  });

  it('the portal shows amounts to the owner only; others learn that ordering is limited', async () => {
    const p = await shopIn('STORE_ONLY');
    await limit('1000', 'MARKET', p.geo.marketId, 50);
    await owe(p, 500n);
    const read = async (auth: Auth) =>
      (
        await http()
          .get(`/api/v1/merchant/merchants/${p.shop.merchantId}/account`)
          .set(auth)
          .expect(200)
      ).body.data;
    expect(await read(p.shop.owner)).toEqual({
      orderingLimited: false,
      usesOwnCouriers: true,
      account: {
        currency: 'YER',
        exponent: 2,
        debtMinor: '500',
        limitMinor: '1000',
        warnAtPercent: 50,
        state: 'WARNING',
      },
    });
    await owe(p, 500n);
    const staff = await couriers.member(ops, p.shop.merchantId, 'STAFF');
    expect(await read(staff)).toEqual({
      orderingLimited: true,
      usesOwnCouriers: true,
      account: null,
    });
    expect((await read(p.shop.owner)).account.state).toBe('OVER');
  });
});
