import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { Test } from '@nestjs/testing';
import { AppModule } from '../../src/app.module.js';
import { parseEnv } from '../../src/config/env.js';
import { productionPostingGate } from '../../src/modules/ledger/application/production-posting-gate.js';
import {
  POSTING_RULE_GATE,
  type PostingRuleGate,
} from '../../src/modules/ledger/application/posting.service.js';
import { configureApp } from '../../src/platform/http/configure-app.js';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OnlinePaymentsService } from '../../src/modules/payments/payments.public.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { type Auth, CRATER } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-SETTLEMENT-002, D-056: an order paid online and delivered by the store's own courier. Agent
 * model (P3m): the platform keeps the commission only; the goods and the delivery fee are the
 * store's. The posting follows who delivered. Off until Finance switches the policy on.
 * Kofta 1,200.00 + 500.00 delivery, commission 10 % = 120.00.
 */
describe('Online orders delivered by the store courier (real API + PostgreSQL)', () => {
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  /** P3m: E = 1,700.00; the store gets 1,200.00 − 120.00 + 500.00. */
  const P3M = {
    'CREDIT merchant_payable': 158000n,
    'CREDIT revenue_commission': 12000n,
    'DEBIT customer_prepayments': 170000n,
  };
  let app: INestApplication;
  let w: OnlineWorld;
  let couriers: ReturnType<typeof merchantCouriers>;
  let online: OnlinePaymentsService;
  let support: Auth;
  let financeA: Auth;
  let financeB: Auth;
  const key = () => `k-${randomUUID()}`;
  // Nothing is refused, except while a test puts the gate in production with these rules approved.
  const production = productionPostingGate('production');
  let inProduction = false;
  let approvedRules = new Set<string>();
  const gate: PostingRuleGate = {
    allows: (rule, marketId) =>
      !inProduction || approvedRules.has(rule.key) || production.allows(rule, marketId),
  };

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    const moduleRef = await Test.createTestingModule({ imports: [AppModule] })
      .overrideProvider(POSTING_RULE_GATE)
      .useValue(gate)
      .compile();
    app = moduleRef.createNestApplication({ logger: false, rawBody: true });
    configureApp(app, parseEnv(process.env));
    await app.init();
    w = await onlineWorld(app);
    couriers = merchantCouriers(w.world);
    online = app.get(OnlinePaymentsService);
    support = await w.world.staff('SUPPORT');
    financeA = await w.world.staff('FINANCE');
    financeB = await w.world.staff('FINANCE');
    w.fake.setDefaultScenario('session');
    await w.enableOnline();
  }, 120_000);

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  const allow = (enabled: boolean) =>
    w.order.setPolicy(w.finance, 'payments.online_store_courier', 'MARKET', w.geo.marketId, {
      enabled,
    });

  type Shop = OnlineWorld['shop'];
  type Mode = 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';

  /** A new merchant in the suite's market with its own courier. */
  async function storeShop(mode: Mode, kind: 'RESTAURANT' | 'GROCERY' = 'RESTAURANT') {
    const shop = await w.world.merchantWithStore(w.ops, w.geo, { kind });
    const category = await w
      .http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await w
      .http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: category.body.data.id, name: 'Kofta', priceMinor: '120000' })
      .expect(201);
    if (kind === 'GROCERY') {
      const stock = await w
        .http()
        .get(`/api/v1/merchant/stores/${shop.storeId}/inventory`)
        .set(shop.owner)
        .expect(200);
      await w
        .http()
        .post(
          `/api/v1/merchant/stores/${shop.storeId}/inventory/${stock.body.data[0].itemId}/adjust`,
        )
        .set(shop.owner)
        .send({ onHand: 100, reason: 'Delivery received' })
        .expect(201);
    }
    const courier = await couriers.merchantCourier(w.ops, shop, { location: near });
    await couriers.setMode(w.ops, shop.storeId, mode);
    return { shop, productId: product.body.data.id as string, courier };
  }
  type StoreShop = Awaited<ReturnType<typeof storeShop>>;

  const attemptOf = (orderId: string) =>
    w.prisma.paymentAttempt.findFirstOrThrow({ where: { payment: { orderId } } });
  const orderOf = (orderId: string) => w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });

  async function paid(s: StoreShop, quantity = 1) {
    const placed = await w.placeOnline(undefined, {
      quantity,
      missingItemsPolicy: 'REMOVE_AND_CONTINUE',
      store: { storeId: s.shop.storeId, productId: s.productId },
    });
    await w.checkout(placed.customer, placed.orderId).expect(200);
    const attempt = await attemptOf(placed.orderId);
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await online.syncAttempt(attempt.id, 'SYSTEM');
    expect((await orderOf(placed.orderId)).status).toBe('PLACED');
    return placed;
  }
  type Paid = Awaited<ReturnType<typeof paid>>;

  const merchant = (shop: Shop, orderId: string, action: string, body: object = {}) =>
    w.order.merchant(shop.owner, orderId, action, body);
  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}, k = key()) =>
    w
      .http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', k)
      .send(body);
  const offerOf = (deliveryId: string) =>
    w.prisma.deliveryOffer.findFirstOrThrow({ where: { deliveryId, status: 'PENDING' } });
  const acceptOffer = async (auth: Auth, deliveryId: string) =>
    w
      .http()
      .post(`/api/v1/courier/offers/${(await offerOf(deliveryId)).id}/accept`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);

  /** Accepted by the store; the courier search has started. */
  async function searching(s: StoreShop, p: Paid) {
    await merchant(s.shop, p.orderId, 'accept').expect(200);
    const d = await w.prisma.delivery.findFirstOrThrow({ where: { orderId: p.orderId } });
    expect(d.expectedCashMinor).toBe(0n);
    await app.get(DispatchService).startDue(d.id);
    return d.id;
  }

  /** From an accepted offer to handed over; returns what a repeat of the last step needs. */
  async function deliver(s: StoreShop, p: Paid, deliveryId: string, auth: Auth) {
    await merchant(s.shop, p.orderId, 'start-preparing').expect(200);
    await merchant(s.shop, p.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(auth, deliveryId, step).expect(200);
    }
    const code = await w
      .http()
      .post(`/api/v1/orders/${p.orderId}/delivery-pin`)
      .set(p.customer.auth)
      .send({});
    const body = {
      collectedMinor: '0',
      ...(code.body.data?.pin ? { pin: code.body.data.pin } : {}),
    };
    const k = key();
    await act(auth, deliveryId, 'delivered', body, k).expect(200);
    return { body, k };
  }

  async function completedByStore(s: StoreShop, quantity = 1) {
    const p = await paid(s, quantity);
    const deliveryId = await searching(s, p);
    await acceptOffer(s.courier.auth, deliveryId);
    const last = await deliver(s, p, deliveryId, s.courier.auth);
    return { ...p, deliveryId, ...last };
  }

  async function completion(orderId: string) {
    const rows = await w.prisma.ledgerTransaction.findMany({
      where: { kind: 'online.order_completed', metadata: { path: ['orderId'], equals: orderId } },
      include: { entries: { include: { account: true } } },
    });
    return rows.map((t) => ({
      rule: t.ruleKey,
      lines: Object.fromEntries(
        t.entries.map((e) => [`${e.direction} ${e.account.code}`, e.amountMinor]),
      ),
    }));
  }

  async function unbalanced() {
    const rows = await w.prisma.$queryRaw<{ difference: string }[]>`
      SELECT coalesce(sum(CASE e.direction WHEN 'DEBIT' THEN e.amount_minor ELSE -e.amount_minor END), 0)::text
             AS difference
        FROM ledger_entries e JOIN ledger_accounts a ON a.id = e.account_id
       WHERE a.market_id = ${w.geo.marketId}::uuid`;
    return rows[0]!.difference;
  }

  it('refuses online payment at both kinds of store courier branch while the policy is off', async () => {
    for (const mode of ['STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const) {
      const s = await storeShop(mode);
      const { quote } = await w.quoteOnline(undefined, {
        store: { storeId: s.shop.storeId, productId: s.productId },
      });
      expect([quote.status, quote.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
      expect(JSON.stringify(quote.body.error.details)).toContain(mode);
    }
  });

  it('a cash quote offers online at a store courier branch only with the policy on', async () => {
    const shops = [await storeShop('STORE_ONLY'), await storeShop('STORE_FIRST_THEN_PLATFORM')];
    for (const enabled of [false, true]) {
      await allow(enabled);
      for (const s of shops) {
        const store = { storeId: s.shop.storeId, productId: s.productId };
        const { c, addressId, quote } = await w.quoteOnline(undefined, { store });
        expect(quote.status).toBe(enabled ? 201 : 422);
        const cash = await w
          .http()
          .post('/api/v1/checkout/quote')
          .set(c.auth)
          .send({ addressId, paymentMethod: 'CASH' })
          .expect(201);
        const read = await w
          .http()
          .get(`/api/v1/checkout/quotes/${cash.body.data.quoteId}`)
          .set(c.auth)
          .expect(200);
        expect([cash.body.data.onlineAvailable, read.body.data.onlineAvailable]).toEqual([
          enabled,
          enabled,
        ]);
      }
    }
  });

  it('in production offers online payment only where each possible completion rule is approved', async () => {
    await allow(true);
    const platform = 'online.order_completed.platform_courier';
    const store = 'online.order_completed.merchant_courier';
    const quoted = async (s: StoreShop) =>
      (
        await w.quoteOnline(undefined, {
          store: { storeId: s.shop.storeId, productId: s.productId },
        })
      ).quote.status;
    const storeOnly = await storeShop('STORE_ONLY');
    const storeFirst = await storeShop('STORE_FIRST_THEN_PLATFORM');
    inProduction = true;
    try {
      for (const [approved, expected] of [
        [[], [422, 422]],
        [[platform], [422, 422]],
        [[store], [201, 422]],
        [
          [platform, store],
          [201, 201],
        ],
      ] as const) {
        approvedRules = new Set<string>(approved);
        expect([await quoted(storeOnly), await quoted(storeFirst)]).toEqual(expected);
      }
    } finally {
      inProduction = false;
    }
  });

  it('posts the commission only as income when the store courier delivers, once', async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY');
    const done = await completedByStore(s);
    expect((await orderOf(done.orderId)).status).toBe('COMPLETED');
    expect(await completion(done.orderId)).toEqual([
      { rule: 'online.order_completed.merchant_courier', lines: P3M },
    ]);
    // The same request again posts nothing more; the courier earns nothing from the platform.
    await act(s.courier.auth, done.deliveryId, 'delivered', done.body, done.k).expect(200);
    expect(await completion(done.orderId)).toHaveLength(1);
    expect(await w.prisma.ledgerAccount.count({ where: { ownerId: s.courier.userId } })).toBe(0);
    expect(await unbalanced()).toBe('0');
  });

  it('records an order placed before the policy was switched off', async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY');
    const p = await paid(s);
    await allow(false);
    const deliveryId = await searching(s, p);
    await acceptOffer(s.courier.auth, deliveryId);
    await deliver(s, p, deliveryId, s.courier.auth);
    expect(await completion(p.orderId)).toEqual([
      { rule: 'online.order_completed.merchant_courier', lines: P3M },
    ]);
  });

  it('follows the platform courier who took over at a store-first branch', async () => {
    await allow(true);
    const s = await storeShop('STORE_FIRST_THEN_PLATFORM');
    const platform = await w.world.courier(w.ops, w.geo.cityId, { online: true, location: near });
    const p = await paid(s);
    const deliveryId = await searching(s, p);
    await w
      .http()
      .post(`/api/v1/courier/offers/${(await offerOf(deliveryId)).id}/decline`)
      .set(s.courier.auth)
      .expect(200);
    await acceptOffer(platform.auth, deliveryId);
    await deliver(s, p, deliveryId, platform.auth);
    const [posted] = await completion(p.orderId);
    expect(posted).toEqual({
      rule: 'online.order_completed.platform_courier',
      lines: {
        'CREDIT merchant_payable': 108000n,
        'CREDIT revenue_commission': 12000n,
        'CREDIT revenue_delivery_fee': 50000n,
        'DEBIT customer_prepayments': 170000n,
      },
    });
    expect(await unbalanced()).toBe('0');
  });

  it('refunds a cancelled order in full and posts no completion', async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY');
    const p = await paid(s);
    await w
      .http()
      .post(`/api/v1/orders/${p.orderId}/cancel`)
      .set(p.customer.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    const refunds = await w.prisma.refund.findMany({ where: { orderId: p.orderId } });
    expect(refunds.map((r) => r.amountMinor)).toEqual([170000n]);
    expect(await completion(p.orderId)).toEqual([]);
    expect(await unbalanced()).toBe('0');
  });

  it('records the amended totals after a missing item', async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY', 'GROCERY');
    const p = await paid(s, 2);
    const item = await w.prisma.orderItem.findFirstOrThrow({ where: { orderId: p.orderId } });
    await merchant(s.shop, p.orderId, 'unavailable-items', {
      items: [{ orderItemId: item.id, unavailableQuantity: 1 }],
    }).expect(200);
    const deliveryId = await searching(s, p);
    await acceptOffer(s.courier.auth, deliveryId);
    await deliver(s, p, deliveryId, s.courier.auth);
    expect(await completion(p.orderId)).toEqual([
      { rule: 'online.order_completed.merchant_courier', lines: P3M },
    ]);
    const refunds = await w.prisma.refund.findMany({ where: { orderId: p.orderId } });
    expect(refunds.map((r) => r.amountMinor)).toEqual([120000n]);
    expect(await unbalanced()).toBe('0');
  });

  it('a refund after completion takes the delivery fee from the store, never from the platform', async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY');
    const done = await completedByStore(s);
    const proposal = await w
      .http()
      .post(`/api/v1/admin/orders/${done.orderId}/refund-requests`)
      .set(support)
      .set('Idempotency-Key', key())
      .send({ amountMinor: '50000', reasonCode: 'GOODWILL', note: 'Fee returned' })
      .expect(201);
    const approve = (auth: Auth, deliveryFee: string, store: string) =>
      w
        .http()
        .post(`/api/v1/admin/refund-requests/${proposal.body.data.id}/approve`)
        .set(auth)
        .set('Idempotency-Key', key())
        .send({
          expectedVersion: proposal.body.data.version,
          allocation: {
            merchantPayableReversalMinor: store,
            commissionReversalMinor: '0',
            deliveryFeeReversalMinor: deliveryFee,
            platformDiscountReversalMinor: '0',
            platformAbsorbedMinor: '0',
          },
        });
    const wrong = await approve(financeA, '50000', '0');
    expect([wrong.status, wrong.body.error.code]).toEqual([
      400,
      'ALLOCATION_DELIVERY_FEE_NOT_PLATFORM',
    ]);
    expect(await w.prisma.refund.count({ where: { orderId: done.orderId } })).toBe(0);
    await approve(financeB, '0', '50000').expect(200);
    expect(await unbalanced()).toBe('0');
  });

  it("shows the sale on the store's settlement statement with the fee inside", async () => {
    await allow(true);
    const s = await storeShop('STORE_ONLY');
    const done = await completedByStore(s);
    await new Promise((resolve) => setTimeout(resolve, 10));
    await app.get(StatementBuilderService).requestManualRun({
      marketId: w.geo.marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const statement = await w.prisma.settlementStatement.findFirstOrThrow({
      where: { partyId: s.shop.merchantId },
      omit: { periodStart: true },
      include: { lines: true },
    });
    expect(statement.netMinor).toBe(158000n);
    expect(statement.lines.map((l) => l.effectMinor)).toEqual([158000n]);
    expect((await orderOf(done.orderId)).status).toBe('COMPLETED');
  });
});
