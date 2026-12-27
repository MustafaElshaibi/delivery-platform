import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import { OrderLifecycle } from '../../src/modules/ordering/application/order-lifecycle.js';
import { OrderRevisions } from '../../src/modules/ordering/application/order-revisions.js';
import { OnlinePaymentsService } from '../../src/modules/payments/application/online-payments.service.js';
import { PaymentDeadlineService } from '../../src/modules/payments/payments.public.js';
import {
  PromotionPricing,
  PromotionRedemptions,
} from '../../src/modules/promotions/promotions.public.js';
import { StatementBuilderService } from '../../src/modules/settlement/application/statement-builder.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, rand } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/**
 * T-PROMO-001 slice S1 (ADR-0048): store offers and platform promo codes against the real API and
 * PostgreSQL. Money: the worked example of payments-and-settlements.md §4 split into its two
 * halves (Dm only, Dp only), from quote to ledger and statement.
 */
describe('Offers and promo codes (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let dispatch: DispatchService;
  let lifecycle: OrderLifecycle;
  let financeB: Auth;
  const http = () => w.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const day = 86_400_000;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    dispatch = app.get(DispatchService);
    lifecycle = app.get(OrderLifecycle);
    financeB = await w.world.staff('FINANCE');
    w.fake.setDefaultScenario('session');
  });

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  /** The parts of the API answers the assertions read. */
  interface Money {
    totals: { payableMinor: string };
    items: { discountShareMinor: string }[];
    lines: { discountShareMinor: string }[];
    discount: { amountMinor: string };
  }
  interface Suggestion {
    refundMinor: string;
    allocation: { platformDiscountReversalMinor: string; merchantPayableReversalMinor: string };
  }

  // ── fixtures ────────────────────────────────────────────────────────────────

  type Customer = Awaited<ReturnType<OnlineWorld['world']['customer']>>;
  type Priced = Awaited<ReturnType<OnlineWorld['order']['pricedShop']>>;

  const limits = {
    maxOfferRateBps: 5000,
    maxOfferDays: 60,
    maxOfferAmount: { amountMinor: '10000000', currency: 'YER' },
    maxCodeBudget: { amountMinor: '100000000', currency: 'YER' },
    ownApprovalMaxBudget: { amountMinor: '1000000', currency: 'YER' },
  };

  const post = (auth: Auth, path: string, body: object = {}) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', key()).send(body);
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);

  async function product(shop: Priced['shop'], name: string, priceMinor: string) {
    const category = await post(shop.owner, `/merchant/stores/${shop.storeId}/categories`, {
      name: `${name} ${rand()}`,
    }).expect(201);
    return (
      await post(shop.owner, `/merchant/stores/${shop.storeId}/products`, {
        categoryId: category.body.data.id,
        name,
        priceMinor,
      }).expect(201)
    ).body.data.id as string;
  }

  /** The worked example's market: items 1,399.75 and 1,249.75, fee 800.00, commission 15 %. */
  async function workedShop(priced?: Priced) {
    const base = priced ?? (await w.order.pricedShop(w.ops));
    const rule = { scope: 'MARKET', scopeId: base.geo.marketId, fixture: true };
    await post(w.finance, '/admin/pricing/delivery-fee-rules', {
      ...rule,
      deliveryFeeMinor: '80000',
    }).expect(201);
    await post(w.finance, '/admin/pricing/commission-rules', {
      ...rule,
      strategy: 'PERCENTAGE',
      rateBps: 1500,
    }).expect(201);
    await w.order.setPolicy(w.finance, 'promotions.limits', 'MARKET', base.geo.marketId, limits);
    const a = await product(base.shop, 'Grill', '139975');
    const b = await product(base.shop, 'Stew', '124975');
    return { ...base, a, b };
  }
  type Shop = Awaited<ReturnType<typeof workedShop>>;

  const period = () => ({
    startsAt: new Date(Date.now() - 60_000).toISOString(),
    endsAt: new Date(Date.now() + 30 * day).toISOString(),
  });

  /** A store offer, drafted and activated by the owner. */
  async function offer(shop: Priced['shop'], terms: object) {
    const base = `/merchant/stores/${shop.storeId}/offers`;
    const draft = await post(shop.owner, base, {
      name: 'Store offer',
      discountType: 'FIXED',
      ...period(),
      ...terms,
    }).expect(201);
    const active = await post(shop.owner, `${base}/${draft.body.data.id}/activate`, {
      expectedVersion: 0,
    }).expect(200);
    return active.body.data as { id: string; version: number };
  }

  const codeName = () => `C${rand()}`.toUpperCase().slice(0, 20);

  const draftCode = (marketId: string, terms: object = {}, code = codeName()) =>
    post(w.ops, '/admin/promo-codes', {
      marketId,
      code,
      name: 'Platform code',
      discountType: 'FIXED',
      amountMinor: '15000',
      budgetMinor: '1000000',
      perCustomerLimit: 1,
      ...period(),
      ...terms,
    });

  /** A platform code drafted by Operations and activated by Finance. */
  async function promoCode(marketId: string, terms: object = {}) {
    const draft = await draftCode(marketId, terms).expect(201);
    const active = await post(w.finance, `/admin/promo-codes/${draft.body.data.id}/activate`, {
      expectedVersion: 0,
      reason: 'Campaign approved',
    }).expect(200);
    return active.body.data as { id: string; code: string; version: number };
  }

  const promotionOf = (id: string) => w.prisma.promotion.findUniqueOrThrow({ where: { id } });
  const redemptionOf = (orderId: string) =>
    w.prisma.promotionRedemption.findUnique({ where: { orderId } });
  const orderOf = (orderId: string) =>
    w.prisma.order.findUniqueOrThrow({
      where: { id: orderId },
      include: { items: { orderBy: { position: 'asc' } } },
    });

  async function addressOf(c: Customer, storeId: string) {
    return (
      await post(c.auth, '/me/addresses', {
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: await w.world.storeMarket(storeId),
      }).expect(201)
    ).body.data.id as string;
  }

  /** A cart of the given products, an address and nothing else yet. */
  async function basket(
    shop: { shop: { storeId: string } },
    items: [productId: string, quantity: number][],
    customer?: Customer,
  ) {
    const c = customer ?? (await w.world.customer());
    for (const [i, [productId, quantity]] of items.entries()) {
      await post(c.auth, '/cart/items', {
        storeId: shop.shop.storeId,
        productId,
        quantity,
        ...(i === 0 ? { replaceCart: true } : {}),
      }).expect(201);
    }
    return { c, addressId: await addressOf(c, shop.shop.storeId) };
  }

  const quote = (
    b: { c: Customer; addressId: string },
    promoCodeText?: string,
    paymentMethod = 'CASH',
  ) =>
    post(b.c.auth, '/checkout/quote', {
      addressId: b.addressId,
      paymentMethod,
      ...(promoCodeText ? { promoCode: promoCodeText } : {}),
    });

  const order = (
    b: { c: Customer; addressId: string },
    quoteId: string,
    extra: { paymentMethod?: string; missingItemsPolicy?: string } = {},
  ) =>
    post(b.c.auth, '/orders', {
      quoteId,
      addressId: b.addressId,
      paymentMethod: 'CASH',
      ...extra,
    });

  async function placed(
    shop: Shop,
    items: [string, number][],
    promo?: string,
    customer?: Customer,
  ) {
    const b = await basket(shop, items, customer);
    const q = await quote(b, promo).expect(201);
    const res = await order(b, q.body.data.quoteId).expect(201);
    return { ...b, orderId: res.body.data.id as string, view: res.body.data, quote: q.body.data };
  }

  const merchant = (shop: Shop, orderId: string, action: string, body: object = {}) =>
    w.order.merchant(shop.shop.owner, orderId, action, body);

  /** Accepted, delivered by the courier with the full cash. */
  async function deliver(shop: Shop, orderId: string, courier: { auth: Auth }, fail = false) {
    await merchant(shop, orderId, 'accept').expect(200);
    const d = await w.prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await dispatch.startDue(d.id);
    const pending = await w.prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    await post(courier.auth, `/courier/offers/${pending.id}/accept`).expect(200);
    await merchant(shop, orderId, 'start-preparing').expect(200);
    await merchant(shop, orderId, 'ready').expect(200);
    const step = (action: string, body: object = {}) =>
      post(courier.auth, `/courier/deliveries/${d.id}/${action}`, body).expect(200);
    for (const action of ['arrived', 'picked-up', 'departed']) await step(action);
    if (fail) await step('failed', { cause: 'CUSTOMER_REFUSED' });
    else await step('delivered', { collectedMinor: d.expectedCashMinor.toString() });
    return d.id;
  }

  const platformCourier = (shop: Shop) =>
    w.world.courier(w.ops, shop.geo.cityId, { online: true, location: near });

  /** Every ledger line of an order's transactions except the courier's pay, netted per account. */
  async function ledgerOf(orderId: string, kindFilter?: (kind: string) => boolean) {
    const payments = await w.prisma.payment.findMany({ where: { orderId } });
    const rows = await w.prisma.ledgerTransaction.findMany({
      where: {
        OR: [
          { sourceId: { in: payments.map((p) => p.id) } },
          { metadata: { path: ['orderId'], equals: orderId } },
        ],
      },
      include: { entries: { include: { account: true } } },
    });
    const lines: Record<string, bigint> = {};
    let difference = 0n;
    for (const t of rows) {
      const sides = t.entries.reduce(
        (n, e) => n + (e.direction === 'DEBIT' ? e.amountMinor : -e.amountMinor),
        0n,
      );
      difference += sides;
      if (kindFilter && !kindFilter(t.kind)) continue;
      for (const e of t.entries) {
        if (/courier_payable|expense_courier_cost/.test(e.account.code)) continue;
        const name = `${e.direction} ${e.account.code}`;
        lines[name] = (lines[name] ?? 0n) + e.amountMinor;
      }
    }
    expect(difference).toBe(0n);
    return lines;
  }

  async function statementNet(shop: Shop) {
    await new Promise((resolve) => setTimeout(resolve, 10));
    await app.get(StatementBuilderService).requestManualRun({
      marketId: shop.geo.marketId,
      stream: 'MERCHANT',
      cutoffAt: new Date(),
      actorId: randomUUID(),
    });
    const [statement] = await w.prisma.settlementStatement.findMany({
      where: { partyId: shop.shop.merchantId },
      omit: { periodStart: true },
    });
    return statement!.netMinor;
  }

  // ── the worked example ──────────────────────────────────────────────────────

  const halves = {
    store: {
      shares: ['10566', '9434'],
      discount: 20000n,
      commission: 36743n,
      payable: 325000n,
      merchantOwed: 208207n,
    },
    platform: {
      shares: ['7925', '7075'],
      discount: 15000n,
      commission: 39743n,
      payable: 330000n,
      merchantOwed: 225207n,
    },
  } as const;

  /** A new branch in the suite's online market, so no other test's offer applies there. */
  async function onlineShop() {
    const shop = await w.world.merchantWithStore(w.ops, w.geo);
    await w.enableOnline();
    return { geo: w.geo, shop, productId: w.productId };
  }

  /** Pricing as it was before D-074b: no store is known to use its own couriers. */
  function beforeStoreCourierRule(): () => void {
    const pricing = app.get(PromotionPricing);
    const choose = pricing.choose.bind(pricing);
    pricing.choose = (db, query) => choose(db, { ...query, storeMayUseOwnCouriers: false });
    return () => {
      pricing.choose = choose;
    };
  }

  async function setUp(half: keyof typeof halves, priced?: Priced) {
    const shop = await workedShop(priced);
    let code: string | undefined;
    if (half === 'store') await offer(shop.shop, { amountMinor: '20000' });
    else code = (await promoCode(shop.geo.marketId)).code;
    return { shop, code };
  }

  function expectMoney(half: keyof typeof halves, view: Money, quoted: Money) {
    const x = halves[half];
    expect(quoted).toMatchObject({
      itemsSubtotalMinor: '264950',
      discountMinor: x.discount.toString(),
      discount: { amountMinor: x.discount.toString() },
      promoNotice: null,
      payableMinor: x.payable.toString(),
      cashRoundingMinor: '50',
    });
    expect(quoted.lines.map((l: Money['lines'][number]) => l.discountShareMinor)).toEqual(x.shares);
    expect(view.totals.payableMinor).toBe(x.payable.toString());
    expect(view.items.map((i: Money['items'][number]) => i.discountShareMinor)).toEqual(x.shares);
    expect(view.discount.amountMinor).toBe(x.discount.toString());
    // Who pays for it is not the customer's business.
    expect(JSON.stringify([quoted, view])).not.toMatch(/fundedBy|MERCHANT|PLATFORM/);
  }

  describe.each(['store', 'platform'] as const)('the %s-funded half', (half) => {
    const x = halves[half];
    const platformPaid = half === 'platform' ? x.discount : 0n;

    it('cash with a platform courier: totals, ledger and statement to the minor unit', async () => {
      const { shop, code } = await setUp(half);
      const courier = await platformCourier(shop);
      const t = await placed(
        shop,
        [
          [shop.a, 1],
          [shop.b, 1],
        ],
        code,
      );
      expectMoney(half, t.view, t.quote);
      const row = await orderOf(t.orderId);
      expect(row.commissionMinor).toBe(x.commission);
      expect(row.merchantDiscountMinor).toBe(half === 'store' ? x.discount : 0n);
      expect(row.platformDiscountMinor).toBe(platformPaid);
      expect((await redemptionOf(t.orderId))?.status).toBe('RESERVED');

      await deliver(shop, t.orderId, courier);
      expect(await ledgerOf(t.orderId)).toEqual({
        'DEBIT courier_cash_in_hand': x.payable,
        ...(platformPaid ? { 'DEBIT expense_platform_discount': platformPaid } : {}),
        'CREDIT merchant_payable': x.merchantOwed,
        'CREDIT revenue_commission': x.commission,
        'CREDIT revenue_delivery_fee': 80000n,
        'CREDIT cash_rounding_result': 50n,
      });
      expect((await redemptionOf(t.orderId))?.status).toBe('SPENT');
      expect(await statementNet(shop)).toBe(x.merchantOwed);
    });

    it('cash with the merchant courier: the merchant keeps the cash and owes the difference', async () => {
      // A platform code is refused there now (D-074b); orders placed before still go through the
      // books, so for that half the order is placed as it was before the rule.
      const restore = half === 'platform' ? beforeStoreCourierRule() : null;
      const { shop, code } = await setUp(half);
      const couriers = merchantCouriers(w.world);
      await couriers.setMode(w.ops, shop.shop.storeId, 'STORE_ONLY');
      const own = await couriers.merchantCourier(w.ops, shop.shop, { location: near });
      const t = await placed(
        shop,
        [
          [shop.a, 1],
          [shop.b, 1],
        ],
        code,
      );
      restore?.();
      expectMoney(half, t.view, t.quote);
      await deliver(shop, t.orderId, own);
      const due = x.commission + 50n;
      expect(await ledgerOf(t.orderId)).toEqual({
        'DEBIT merchant_receivable': due,
        'CREDIT revenue_commission': x.commission,
        'CREDIT cash_rounding_result': 50n,
        ...(platformPaid
          ? {
              'DEBIT expense_platform_discount': platformPaid,
              'CREDIT merchant_payable': platformPaid,
            }
          : {}),
      });
      expect(await statementNet(shop)).toBe(platformPaid - due);
    });

    it('online sandbox: captured, completed and posted', async () => {
      // The suite's online market already has card payment on.
      const { shop, code } = await setUp(half, await onlineShop());
      const b = await basket(shop, [
        [shop.a, 1],
        [shop.b, 1],
      ]);
      const q = await quote(b, code, 'ONLINE').expect(201);
      const payable = x.payable - 50n;
      expect(q.body.data.payableMinor).toBe(payable.toString());
      const res = await order(b, q.body.data.quoteId, { paymentMethod: 'ONLINE' }).expect(201);
      const orderId = res.body.data.id as string;
      await w.checkout(b.c, orderId).expect(200);
      const attempt = await w.prisma.paymentAttempt.findFirstOrThrow({
        where: { payment: { orderId } },
      });
      w.fake.pay(w.fake.sessionRefOf(attempt.id));
      await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');
      for (const step of ['accept', 'start-preparing', 'ready']) {
        await merchant(shop, orderId, step).expect(200);
      }
      await w.prisma.$transaction((tx) =>
        app.get(OrderFulfilmentAdapter).complete(tx, orderId, null, 'PLATFORM'),
      );
      const lines = await ledgerOf(orderId);
      expect(lines['CREDIT merchant_payable']).toBe(x.merchantOwed);
      expect(lines['CREDIT revenue_commission']).toBe(x.commission);
      expect(lines['CREDIT revenue_delivery_fee']).toBe(80000n);
      expect(lines['DEBIT expense_platform_discount']).toBe(platformPaid || undefined);
      expect(lines['DEBIT customer_prepayments']).toBe(payable);
      expect((await redemptionOf(orderId))?.status).toBe('SPENT');

      // The proposal for refunding each line comes from the stored shares (D-032: not applied).
      const refunds = await get(w.finance, `/admin/orders/${orderId}/refunds`).expect(200);
      const suggestions = refunds.body.data.lineSuggestions;
      expect(suggestions.map((s: Suggestion) => s.refundMinor)).toEqual(
        [139975n, 124975n].map((total, i) => (total - BigInt(x.shares[i]!)).toString()),
      );
      expect(
        suggestions.map((s: Suggestion) => s.allocation.platformDiscountReversalMinor),
      ).toEqual(half === 'platform' ? x.shares : ['0', '0']);
      expect(
        suggestions.reduce(
          (n: bigint, s: Suggestion) => n + BigInt(s.allocation.merchantPayableReversalMinor),
          0n,
        ),
      ).toBe(x.merchantOwed);
    });
  });

  // ── choosing the discount ───────────────────────────────────────────────────

  describe('which discount an order gets', () => {
    let shop: Shop;
    beforeAll(async () => {
      shop = await workedShop();
    });

    it('the larger wins; a code that is worth no more is refused in words', async () => {
      await offer(shop.shop, { amountMinor: '10000' });
      await offer(shop.shop, { discountType: 'PERCENTAGE', rateBps: 1000, amountMinor: undefined });
      const b = await basket(shop, [
        [shop.a, 1],
        [shop.b, 1],
      ]);
      const plain = await quote(b).expect(201);
      expect(plain.body.data.discountMinor).toBe('26495');

      const smaller = await promoCode(shop.geo.marketId, { amountMinor: '26495' });
      const tie = await quote(b, smaller.code).expect(201);
      expect(tie.body.data).toMatchObject({
        discountMinor: '26495',
        promoNotice: 'PROMO_STORE_OFFER_BETTER',
        discount: { label: 'Store offer' },
      });
      const bigger = await promoCode(shop.geo.marketId, { amountMinor: '30000' });
      const won = await quote(b, bigger.code.toLowerCase()).expect(201);
      expect(won.body.data).toMatchObject({
        discountMinor: '30000',
        promoNotice: null,
        discount: { label: 'Platform code' },
      });
    });

    it('unknown, draft, ended, not applicable and already used codes have stable refusals', async () => {
      const other = await workedShop();
      const b = await basket(other, [[other.a, 1]]);
      const refused = async (code: string, expected: string) => {
        const res = await quote(b, code).expect(422);
        expect(res.body.error.code).toBe(expected);
      };
      await refused('NOSUCHCODE', 'PROMO_CODE_UNKNOWN');
      const draft = await draftCode(other.geo.marketId).expect(201);
      await refused(draft.body.data.code, 'PROMO_CODE_UNKNOWN');
      // A code of another market says no more than one that never existed.
      const elsewhere = await promoCode(shop.geo.marketId);
      await refused(elsewhere.code, 'PROMO_CODE_UNKNOWN');
      const ended = await promoCode(other.geo.marketId);
      await post(w.ops, `/admin/promo-codes/${ended.id}/end`, {
        expectedVersion: 1,
        reason: 'Campaign over',
      }).expect(200);
      await refused(ended.code, 'PROMO_CODE_ENDED');
      const minimum = await promoCode(other.geo.marketId, { minItemsMinor: '200000' });
      await refused(minimum.code, 'PROMO_CODE_NOT_APPLICABLE');
      const stores = await promoCode(other.geo.marketId, { storeTypes: ['GROCERY'] });
      await refused(stores.code, 'PROMO_CODE_NOT_APPLICABLE');
      const small = await promoCode(other.geo.marketId, {
        budgetMinor: '100',
        amountMinor: '15000',
      });
      await refused(small.code, 'PROMO_CODE_EXHAUSTED');

      const first = await promoCode(other.geo.marketId, { firstOrderOnly: true });
      const once = await promoCode(other.geo.marketId);
      const one = await placed(other, [[other.a, 1]], once.code, b.c);
      await w.order.merchant(other.shop.owner, one.orderId, 'accept').expect(200);
      await post(b.c.auth, '/cart/items', {
        storeId: other.shop.storeId,
        productId: other.a,
        quantity: 1,
      }).expect(201);
      await refused(once.code, 'PROMO_CODE_ALREADY_USED');
      await refused(first.code, 'PROMO_CODE_NOT_APPLICABLE');
    });

    it('chosen products, the percentage ceiling, and never a zero payable amount', async () => {
      const chosen = await workedShop();
      await offer(chosen.shop, {
        discountType: 'PERCENTAGE',
        rateBps: 5000,
        maxDiscountMinor: '40000',
        amountMinor: undefined,
        productIds: [chosen.b],
      });
      const b = await basket(chosen, [
        [chosen.a, 1],
        [chosen.b, 1],
      ]);
      const q = await quote(b).expect(201);
      expect(q.body.data.discountMinor).toBe('40000');
      expect(q.body.data.lines.map((l: Money['lines'][number]) => l.discountShareMinor)).toEqual([
        '0',
        '40000',
      ]);

      // A discount as large as the goods, with free delivery, would leave nothing to pay.
      const free = await workedShop();
      await post(w.finance, '/admin/pricing/delivery-fee-rules', {
        scope: 'MARKET',
        scopeId: free.geo.marketId,
        deliveryFeeMinor: '0',
        fixture: true,
      }).expect(201);
      await offer(free.shop, { amountMinor: '10000000' });
      const nothing = await quote(await basket(free, [[free.a, 1]])).expect(201);
      expect(nothing.body.data).toMatchObject({
        discountMinor: '0',
        discount: null,
        promoNotice: 'PROMO_DISCOUNT_EXCEEDS_TOTAL',
        payableMinor: '140000',
      });
      // Read back, the stored quote says the same.
      const again = await basket(free, [[free.a, 1]]);
      const created = await quote(again).expect(201);
      const stored = await get(
        again.c.auth,
        `/checkout/quotes/${created.body.data.quoteId}`,
      ).expect(200);
      expect(stored.body.data.promoNotice).toBe('PROMO_DISCOUNT_EXCEEDS_TOTAL');
    });

    it('a discounted total is rounded to the cash step like any other', async () => {
      const rounding = await workedShop();
      await offer(rounding.shop, { amountMinor: '40' });
      const q = await quote(await basket(rounding, [[rounding.a, 1]])).expect(201);
      // 1,399.75 − 0.40 + 800.00 = 2,199.35 → 2,199.00 (cash step 1.00).
      expect(q.body.data).toMatchObject({
        exactPayableMinor: '219935',
        cashRoundingMinor: '-35',
        payableMinor: '219900',
      });
    });
  });

  // ── between quote and order ─────────────────────────────────────────────────

  it.each(['pause', 'end', 'exhaust'] as const)(
    'a store offer changed by "%s" between quote and order gives QUOTE_CHANGED',
    async (change) => {
      const shop = await workedShop();
      const mine = await offer(shop.shop, { amountMinor: '15000', budgetMinor: '15000' });
      const b = await basket(shop, [[shop.a, 1]]);
      const q = await quote(b).expect(201);
      expect(q.body.data.discountMinor).toBe('15000');
      if (change === 'exhaust') await placed(shop, [[shop.a, 1]]);
      else {
        await post(
          shop.shop.owner,
          `/merchant/stores/${shop.shop.storeId}/offers/${mine.id}/${change}`,
          { expectedVersion: mine.version },
        ).expect(200);
      }
      const res = await order(b, q.body.data.quoteId).expect(409);
      expect(res.body.error.code).toBe('QUOTE_CHANGED');
      const fresh = res.body.error.details.find(
        (d: { field: string }) => d.field === 'quoteId',
      ).issue;
      const again = await order(b, fresh).expect(201);
      expect(again.body.data.discount).toBeNull();
      expect(await redemptionOf(again.body.data.id)).toBeNull();
    },
  );

  it.each(['pause', 'end', 'exhaust'] as const)(
    'a code changed by "%s" between quote and order gives QUOTE_CHANGED with a fresh quote',
    async (change) => {
      const shop = await workedShop();
      const code = await promoCode(shop.geo.marketId, { budgetMinor: '15000' });
      const b = await basket(shop, [[shop.a, 1]]);
      const q = await quote(b, code.code).expect(201);
      if (change === 'exhaust') await placed(shop, [[shop.a, 1]], code.code);
      else {
        await post(w.ops, `/admin/promo-codes/${code.id}/${change}`, {
          expectedVersion: code.version,
          reason: 'Stop it now',
        }).expect(200);
      }
      const res = await order(b, q.body.data.quoteId).expect(409);
      expect(res.body.error.code).toBe('QUOTE_CHANGED');
      const fresh = res.body.error.details.find(
        (d: { field: string }) => d.field === 'quoteId',
      ).issue;
      const again = await order(b, fresh).expect(201);
      expect(again.body.data.discount).toBeNull();
      expect(await redemptionOf(again.body.data.id)).toBeNull();
    },
  );

  // ── budget and use ──────────────────────────────────────────────────────────

  describe('platform codes at stores with their own couriers (D-074b)', () => {
    const couriersOf = () => merchantCouriers(w.world);
    const refusedCode = (res: { body: { error: { code: string } } }) => res.body.error.code;

    it.each(['STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const)(
      '%s: the code is refused at quote; other refusals and the store offer are unchanged',
      async (mode) => {
        const shop = await workedShop();
        const couriers = couriersOf();
        await couriers.merchantCourier(w.ops, shop.shop, { location: near });
        const code = await promoCode(shop.geo.marketId);
        const draft = await draftCode(shop.geo.marketId).expect(201);
        const ended = await promoCode(shop.geo.marketId);
        await post(w.ops, `/admin/promo-codes/${ended.id}/end`, {
          expectedVersion: 1,
          reason: 'Campaign over',
        }).expect(200);
        await couriers.setMode(w.ops, shop.shop.storeId, mode);
        const b = await basket(shop, [[shop.a, 1]]);

        expect(refusedCode(await quote(b, code.code).expect(422))).toBe('PROMO_CODE_STORE_COURIER');
        // A code that is not running says no more here than anywhere else.
        expect(refusedCode(await quote(b, 'NOSUCHCODE').expect(422))).toBe('PROMO_CODE_UNKNOWN');
        expect(refusedCode(await quote(b, draft.body.data.code).expect(422))).toBe(
          'PROMO_CODE_UNKNOWN',
        );
        expect(refusedCode(await quote(b, ended.code).expect(422))).toBe('PROMO_CODE_ENDED');

        await offer(shop.shop, { amountMinor: '20000' });
        const priced = await quote(b).expect(201);
        expect(priced.body.data.discountMinor).toBe('20000');
        const placedRes = await order(b, priced.body.data.quoteId).expect(201);
        expect((await orderOf(placedRes.body.data.id)).platformDiscountMinor).toBe(0n);
      },
    );

    it('a store that takes its own couriers after the quote: refused at order time, nothing reserved', async () => {
      const shop = await workedShop();
      const code = await promoCode(shop.geo.marketId);
      const b = await basket(shop, [[shop.a, 1]]);
      const q = await quote(b, code.code).expect(201);
      await couriersOf().setMode(w.ops, shop.shop.storeId, 'STORE_FIRST_THEN_PLATFORM');

      expect(refusedCode(await order(b, q.body.data.quoteId).expect(422))).toBe(
        'PROMO_CODE_STORE_COURIER',
      );
      expect(await w.prisma.order.count({ where: { customerId: b.c.userId } })).toBe(0);
      expect(await w.prisma.promotionRedemption.count({ where: { promotionId: code.id } })).toBe(0);
      expect((await promotionOf(code.id)).reservedMinor).toBe(0n);
      // Without the code the checkout goes on.
      const again = await quote(b).expect(201);
      await order(b, again.body.data.quoteId).expect(201);
    });

    it('an order that carries a code is not changed when the store changes its mode', async () => {
      const shop = await workedShop();
      const code = await promoCode(shop.geo.marketId);
      const t = await placed(shop, [[shop.a, 1]], code.code);
      const before = await orderOf(t.orderId);
      await couriersOf().setMode(w.ops, shop.shop.storeId, 'STORE_FIRST_THEN_PLATFORM');

      const after = await orderOf(t.orderId);
      expect(after).toEqual(before);
      expect((await redemptionOf(t.orderId))?.status).toBe('RESERVED');
      await deliver(shop, t.orderId, await platformCourier(shop));
      expect((await redemptionOf(t.orderId))?.status).toBe('SPENT');
      expect((await ledgerOf(t.orderId))['DEBIT expense_platform_discount']).toBe(15000n);
    });

    it('the admin is told which chosen stores it cannot work at', async () => {
      const shop = await workedShop();
      const draft = await draftCode(shop.geo.marketId, { storeIds: [shop.shop.storeId] }).expect(
        201,
      );
      const detail = () => get(w.finance, `/admin/promo-codes/${draft.body.data.id}`).expect(200);
      expect((await detail()).body.data.ownCourierStores).toEqual([]);
      await couriersOf().setMode(w.ops, shop.shop.storeId, 'STORE_FIRST_THEN_PLATFORM');
      expect((await detail()).body.data.ownCourierStores).toEqual([
        { storeId: shop.shop.storeId, storeName: expect.any(String) },
      ]);
    });
  });

  it('parallel orders never pass the budget, whatever their number', async () => {
    const shop = await workedShop();
    const code = await promoCode(shop.geo.marketId, { budgetMinor: '40000' });
    const quoted = [];
    for (let i = 0; i < 5; i++) {
      const b = await basket(shop, [[shop.a, 1]]);
      quoted.push({ b, quoteId: (await quote(b, code.code).expect(201)).body.data.quoteId });
    }
    const results = await Promise.all(quoted.map((t) => order(t.b, t.quoteId)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(2);
    expect(results.filter((r) => r.status === 409)).toHaveLength(3);
    const row = await promotionOf(code.id);
    expect([row.reservedMinor, row.spentMinor]).toEqual([30000n, 0n]);
    expect(await w.prisma.promotionRedemption.count({ where: { promotionId: code.id } })).toBe(2);
  });

  it('one customer in parallel cannot pass the per-customer limit', async () => {
    const shop = await workedShop();
    const code = await promoCode(shop.geo.marketId);
    const b = await basket(shop, [[shop.a, 1]]);
    const quotes = [];
    for (let i = 0; i < 3; i++) {
      quotes.push((await quote(b, code.code).expect(201)).body.data.quoteId);
    }
    const results = await Promise.all(quotes.map((id) => order(b, id)));
    expect(results.filter((r) => r.status === 201)).toHaveLength(1);
    expect((await promotionOf(code.id)).reservedMinor).toBe(15000n);
  });

  it('the per-customer limit holds at the promotion row lock itself', async () => {
    const shop = await workedShop();
    const code = await promoCode(shop.geo.marketId);
    const customer = await w.world.customer();
    // Two orders of one customer carrying the code, both without their redemption. Each is
    // cancelled so that the next can be placed (one active cash order for a new customer).
    const orderIds: string[] = [];
    for (let i = 0; i < 2; i++) {
      const t = await placed(shop, [[shop.a, 1]], code.code, customer);
      await post(t.c.auth, `/orders/${t.orderId}/cancel`).expect(200);
      orderIds.push(t.orderId);
      await w.withOwner(async (db) => {
        await db.query('BEGIN');
        await db.query("SET LOCAL session_replication_role = 'replica'");
        await db.query('DELETE FROM promotion_redemptions WHERE order_id = $1', [t.orderId]);
        await db.query('COMMIT');
      });
    }
    const redemptions = app.get(PromotionRedemptions);
    let firstHolds!: () => void;
    const holding = new Promise<void>((resolve) => (firstHolds = resolve));
    const reserve = (orderId: string, hold: boolean) =>
      w.prisma.$transaction(async (tx) => {
        const taken = await redemptions.reserve(tx, {
          promotionId: code.id,
          orderId,
          storeId: shop.shop.storeId,
          customerId: customer.userId,
          amountMinor: 15000n,
        });
        if (hold) {
          firstHolds();
          // Not committed yet: the second must wait at the row lock, then see this one.
          await new Promise((resolve) => setTimeout(resolve, 500));
        }
        return taken;
      });
    const first = reserve(orderIds[0]!, true);
    await holding;
    const second = reserve(orderIds[1]!, false);
    expect(await Promise.all([first, second])).toEqual([true, false]);
    expect((await promotionOf(code.id)).reservedMinor).toBe(15000n);
  });

  describe('every ending without completion gives budget and use back once', () => {
    let shop: Shop;
    beforeAll(async () => {
      shop = await workedShop();
    });

    async function ending(
      end: (t: Awaited<ReturnType<typeof placed>>) => Promise<unknown>,
      status: string,
    ) {
      const code = await promoCode(shop.geo.marketId);
      const t = await placed(shop, [[shop.a, 1]], code.code);
      expect((await promotionOf(code.id)).reservedMinor).toBe(15000n);
      await end(t);
      expect((await orderOf(t.orderId)).status).toBe(status);
      const check = async () => {
        const row = await promotionOf(code.id);
        expect([row.reservedMinor, row.spentMinor]).toEqual([0n, 0n]);
        expect((await redemptionOf(t.orderId))?.status).toBe('RELEASED');
      };
      await check();
      // A repeated release changes nothing.
      await w.prisma.$transaction((tx) => app.get(PromotionRedemptions).release(tx, t.orderId));
      await check();
      // The customer's one use is free again.
      await placed(shop, [[shop.a, 1]], code.code, t.c);
    }

    it('customer cancel', async () => {
      await ending((t) => post(t.c.auth, `/orders/${t.orderId}/cancel`).expect(200), 'CANCELLED');
    });

    it('merchant reject', async () => {
      await ending(
        (t) => merchant(shop, t.orderId, 'reject', { reasonCode: 'OUT_OF_STOCK' }).expect(200),
        'REJECTED',
      );
    });

    it('acceptance expiry', async () => {
      await ending(async (t) => {
        await w.prisma
          .$executeRaw`UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = ${t.orderId}::uuid`;
        expect(await lifecycle.expireOne(t.orderId)).toBe(true);
        expect(await lifecycle.expireOne(t.orderId)).toBe(false);
      }, 'EXPIRED');
    });

    it('staff cancel', async () => {
      const support = await w.world.staff('SUPPORT');
      await ending(
        (t) =>
          post(support, `/admin/orders/${t.orderId}/cancel`, {
            reasonCode: 'OTHER',
            note: 'Support call',
            inventory: 'RELEASE',
          }).expect(200),
        'CANCELLED',
      );
    });

    it('delivery failure', async () => {
      const courier = await platformCourier(shop);
      await ending(async (t) => {
        await deliver(shop, t.orderId, courier, true);
        const incident = await w.prisma.deliveryIncident.findFirstOrThrow({
          where: { delivery: { orderId: t.orderId } },
        });
        await post(w.ops, `/admin/delivery-incidents/${incident.id}/resolve`, {
          resolution: 'LOST',
          responsibleParty: 'UNDETERMINED',
          note: 'Bag lost on the way',
        }).expect(200);
      }, 'FULFILLMENT_FAILED');
    });

    it('payment window expiry', async () => {
      const online = await workedShop(await onlineShop());
      const code = await promoCode(online.geo.marketId);
      const b = await basket(online, [[online.a, 1]]);
      const q = await quote(b, code.code, 'ONLINE').expect(201);
      const res = await order(b, q.body.data.quoteId, { paymentMethod: 'ONLINE' }).expect(201);
      expect((await promotionOf(code.id)).reservedMinor).toBe(15000n);
      await w.ageWindow(res.body.data.id, 3600);
      await app.get(PaymentDeadlineService).runDeadline(res.body.data.id);
      expect((await orderOf(res.body.data.id)).status).toBe('CANCELLED');
      expect((await promotionOf(code.id)).reservedMinor).toBe(0n);
      expect((await redemptionOf(res.body.data.id))?.status).toBe('RELEASED');
    });
  });

  // ── items removed before acceptance ─────────────────────────────────────────

  describe('items removed before acceptance (grocery, D-015)', () => {
    let shop: Shop;
    beforeAll(async () => {
      const base = await w.order.pricedShop(w.ops);
      const grocery = await w.world.merchantWithStore(w.ops, base.geo, { kind: 'GROCERY' });
      shop = await workedShop({ ...base, shop: grocery });
      const stock = await get(
        grocery.owner,
        `/merchant/stores/${grocery.storeId}/inventory`,
      ).expect(200);
      for (const item of stock.body.data) {
        await post(
          grocery.owner,
          `/merchant/stores/${grocery.storeId}/inventory/${item.itemId}/adjust`,
          { onHand: 100, reason: 'Delivery received' },
        ).expect(201);
      }
    });

    async function grocery(policy: 'REMOVE_AND_CONTINUE' | 'ASK_ME', code?: string) {
      const b = await basket(shop, [
        [shop.a, 3],
        [shop.b, 1],
      ]);
      const q = await quote(b, code).expect(201);
      const res = await order(b, q.body.data.quoteId, { missingItemsPolicy: policy }).expect(201);
      const orderId = res.body.data.id as string;
      return { ...b, orderId, items: (await orderOf(orderId)).items };
    }
    const unavailable = (orderId: string, orderItemId: string, quantity: number) =>
      merchant(shop, orderId, 'unavailable-items', {
        items: [{ orderItemId, unavailableQuantity: quantity }],
      });
    const latest = (orderId: string) =>
      w.prisma.orderRevision.findFirstOrThrow({
        where: { orderId },
        orderBy: { revisionNumber: 'desc' },
      });
    // 10 % of 3 × 1,399.75 + 1,249.75 = 544.90 (A 419.93 and B 124.97 by largest remainder).
    const tenPercent = () =>
      promoCode(shop.geo.marketId, {
        discountType: 'PERCENTAGE',
        rateBps: 1000,
        amountMinor: undefined,
        minItemsMinor: '500000',
      });

    it('a reduced line keeps its share rounded up; conditions are not checked again', async () => {
      const code = await tenPercent();
      const t = await grocery('REMOVE_AND_CONTINUE', code.code);
      const before = await orderOf(t.orderId);
      expect(before.items.map((i) => i.discountShareMinor)).toEqual([41993n, 12497n]);

      await unavailable(t.orderId, t.items[0]!.id, 1).expect(200);
      const r = await latest(t.orderId);
      // ceil(41993 × 2 ÷ 3) = 27996; the line of B is untouched.
      expect(r.platformDiscountMinor).toBe(27996n + 12497n);
      expect(r.commissionMinor).toBe(60739n);
      expect(r.payableMinor <= before.payableMinor).toBe(true);
      expect((await promotionOf(code.id)).reservedMinor).toBe(40493n);
      expect((await redemptionOf(t.orderId))?.amountMinor).toBe(40493n);
      const view = await get(t.c.auth, `/orders/${t.orderId}`).expect(200);
      expect(view.body.data.discount.amountMinor).toBe('40493');
      expect(view.body.data.items.map((i: Money['items'][number]) => i.discountShareMinor)).toEqual(
        ['27996', '12497'],
      );

      // Removing a whole line leaves only the other's share, below the code's minimum order.
      await unavailable(t.orderId, t.items[1]!.id, 1).expect(200);
      expect((await latest(t.orderId)).platformDiscountMinor).toBe(27996n);
      expect((await promotionOf(code.id)).reservedMinor).toBe(27996n);
    });

    it('a store offer: commission on the new base, shares, reservation and the books', async () => {
      const mine = await offer(shop.shop, {
        discountType: 'PERCENTAGE',
        rateBps: 1000,
        amountMinor: undefined,
        budgetMinor: '1000000',
      });
      const t = await grocery('REMOVE_AND_CONTINUE');
      const before = await orderOf(t.orderId);
      expect(before.merchantDiscountMinor).toBe(54490n);
      await unavailable(t.orderId, t.items[0]!.id, 1).expect(200);
      const r = await latest(t.orderId);
      // Items 2 × 1,399.75 + 1,249.75 = 4,049.25; kept shares 279.96 + 124.97 = 404.93;
      // commission 15 % of 3,644.32 = 546.65.
      expect([r.itemsSubtotalMinor, r.merchantDiscountMinor, r.platformDiscountMinor]).toEqual([
        404925n,
        40493n,
        0n,
      ]);
      expect(r.commissionBaseMinor).toBe(364432n);
      expect(r.commissionMinor).toBe(54665n);
      expect((await redemptionOf(t.orderId))?.amountMinor).toBe(40493n);
      expect((await promotionOf(mine.id)).reservedMinor).toBe(40493n);

      await deliver(shop, t.orderId, await platformCourier(shop));
      const lines = await ledgerOf(t.orderId);
      expect(lines['CREDIT merchant_payable']).toBe(364432n - 54665n);
      expect(lines['CREDIT revenue_commission']).toBe(54665n);
      expect(lines['DEBIT courier_cash_in_hand']).toBe(r.payableMinor);
      expect(lines['DEBIT expense_platform_discount']).toBeUndefined();
      const after = await promotionOf(mine.id);
      expect([after.reservedMinor, after.spentMinor]).toEqual([0n, 40493n]);
      // Later tests of this branch use codes.
      await post(shop.shop.owner, `/merchant/stores/${shop.shop.storeId}/offers/${mine.id}/end`, {
        expectedVersion: mine.version,
      }).expect(200);
    });

    it('an amendment that expires releases, or keeps the reduced reservation', async () => {
      const expire = async (onExpiry: 'CANCEL' | 'REMOVE_AND_CONTINUE') => {
        await w.order.setPolicy(w.ops, 'ordering.amendments', 'MARKET', shop.geo.marketId, {
          responseSeconds: 600,
          onExpiry,
        });
        const code = await tenPercent();
        const t = await grocery('ASK_ME', code.code);
        await unavailable(t.orderId, t.items[0]!.id, 1).expect(200);
        await w.withOwner(async (db) => {
          await db.query('BEGIN');
          await db.query("SET LOCAL session_replication_role = 'replica'");
          await db.query(
            `UPDATE order_amendments SET deadline_at = now() - interval '1 second' WHERE order_id = $1`,
            [t.orderId],
          );
          await db.query('COMMIT');
        });
        await app.get(OrderRevisions).expireDue();
        const held = (await promotionOf(code.id)).reservedMinor;
        return { redemption: await redemptionOf(t.orderId), held };
      };
      expect(await expire('CANCEL')).toMatchObject({
        redemption: { status: 'RELEASED' },
        held: 0n,
      });
      expect(await expire('REMOVE_AND_CONTINUE')).toMatchObject({
        redemption: { status: 'RESERVED', amountMinor: 40493n },
        held: 40493n,
      });
    });

    it('everything removed ends the order and releases the whole reservation', async () => {
      const code = await tenPercent();
      const t = await grocery('REMOVE_AND_CONTINUE', code.code);
      await merchant(shop, t.orderId, 'unavailable-items', {
        items: t.items.map((i) => ({ orderItemId: i.id, unavailableQuantity: i.quantity })),
      }).expect(200);
      expect((await orderOf(t.orderId)).status).toBe('CANCELLED');
      expect((await promotionOf(code.id)).reservedMinor).toBe(0n);
      expect((await redemptionOf(t.orderId))?.status).toBe('RELEASED');
    });

    it('a store that takes its own couriers does not change an amended order’s code', async () => {
      const code = await tenPercent();
      const t = await grocery('REMOVE_AND_CONTINUE', code.code);
      const couriers = merchantCouriers(w.world);
      await couriers.setMode(w.ops, shop.shop.storeId, 'STORE_FIRST_THEN_PLATFORM');
      try {
        await unavailable(t.orderId, t.items[0]!.id, 1).expect(200);
        expect((await latest(t.orderId)).platformDiscountMinor).toBe(27996n + 12497n);
        expect((await redemptionOf(t.orderId))?.amountMinor).toBe(40493n);
      } finally {
        await couriers.setMode(w.ops, shop.shop.storeId, 'PLATFORM_ONLY');
      }
    });

    it('an amendment keeps the reservation until approved; declining releases it', async () => {
      await w.order.setPolicy(w.ops, 'ordering.amendments', 'MARKET', shop.geo.marketId, {
        responseSeconds: 600,
        onExpiry: 'CANCEL',
      });
      const code = await tenPercent();
      const decide = async (decision: 'approve' | 'decline') => {
        const t = await grocery('ASK_ME', code.code);
        await unavailable(t.orderId, t.items[0]!.id, 1).expect(200);
        const held = (await redemptionOf(t.orderId))!.amountMinor;
        expect(held).toBe(54490n);
        const view = await get(t.c.auth, `/orders/${t.orderId}`).expect(200);
        expect(
          view.body.data.pendingAmendment.lines.map(
            (l: Money['lines'][number]) => l.discountShareMinor,
          ),
        ).toEqual(['27996', '12497']);
        expect(view.body.data.pendingAmendment.proposedDiscountMinor).toBe('40493');
        await post(t.c.auth, `/orders/${t.orderId}/amendment/${decision}`, {
          expectedStatus: 'PLACED',
        }).expect(200);
        return redemptionOf(t.orderId);
      };
      expect(await decide('approve')).toMatchObject({ status: 'RESERVED', amountMinor: 40493n });
      // The approved order still holds its part of the budget; the declined one gave all of it back.
      expect(await decide('decline')).toMatchObject({ status: 'RELEASED' });
      expect((await promotionOf(code.id)).reservedMinor).toBe(40493n);
    });
  });

  // ── who may do what ─────────────────────────────────────────────────────────

  describe('management', () => {
    let shop: Shop;
    beforeAll(async () => {
      shop = await workedShop();
    });

    it('nearby offers: the newest per branch the customer may use, only where it delivers', async () => {
      const shop = await workedShop();
      const nearby = async (point = CRATER) =>
        (
          await http()
            .get('/api/v1/store-offers')
            .query({ ...point, marketId: shop.geo.marketId })
            .expect(200)
        ).body.data as { store: { id: string }; offer: { id: string } }[];
      expect(await nearby()).toEqual([]);

      const older = await offer(shop.shop, { amountMinor: '10000' });
      await offer(shop.shop, { amountMinor: '20000', firstOrderOnly: true });
      expect((await nearby()).map((n) => [n.store.id, n.offer.id])).toEqual([
        [shop.shop.storeId, older.id],
      ]);
      const [found] = await nearby();
      expect(Object.keys(found!.offer).sort()).toEqual(['id', 'name', 'nameAr']);
      expect(found!.store).toHaveProperty('deliveryFeeMinor');

      expect(await nearby({ lat: CRATER.lat + 5, lng: CRATER.lng })).toEqual([]);
      await post(shop.shop.owner, `/merchant/stores/${shop.shop.storeId}/offers/${older.id}/end`, {
        expectedVersion: older.version,
      }).expect(200);
      expect(await nearby()).toEqual([]);
    });

    it('store offers stay within the limits, and none exist without them', async () => {
      const base = `/merchant/stores/${shop.shop.storeId}/offers`;
      const draft = (terms: object) =>
        post(shop.shop.owner, base, {
          name: 'Offer',
          discountType: 'PERCENTAGE',
          rateBps: 1000,
          ...period(),
          ...terms,
        });
      expect((await draft({ rateBps: 5001 }).expect(422)).body.error.code).toBe(
        'PROMOTION_OVER_LIMIT',
      );
      await draft({ endsAt: new Date(Date.now() + 61 * day).toISOString() }).expect(422);
      await draft({ productIds: [w.productId] }).expect(400);
      // A merchant cannot make a code or choose who pays.
      await draft({ code: 'FREE1234' }).expect(400);
      await draft({ fundedBy: 'PLATFORM' }).expect(400);

      const unconfigured = await w.order.pricedShop(w.ops);
      const res = await post(
        unconfigured.shop.owner,
        `/merchant/stores/${unconfigured.shop.storeId}/offers`,
        { name: 'Offer', discountType: 'PERCENTAGE', rateBps: 100, ...period() },
      ).expect(422);
      expect(res.body.error.code).toBe('PROMOTION_LIMITS_NOT_CONFIGURED');
      const code = await draftCode(unconfigured.geo.marketId).expect(201);
      const activation = await post(w.finance, `/admin/promo-codes/${code.body.data.id}/activate`, {
        expectedVersion: 0,
        reason: 'Campaign',
      }).expect(422);
      expect(activation.body.error.code).toBe('PROMOTION_LIMITS_NOT_CONFIGURED');
    });

    it('a merchant never reaches a platform code or another store', async () => {
      const code = await promoCode(shop.geo.marketId);
      const other = await w.world.merchantWithStore(w.ops, shop.geo);
      const mine = await offer(shop.shop, { amountMinor: '100' });
      await get(other.owner, `/admin/promo-codes`).expect(403);
      await post(other.owner, `/admin/promo-codes/${code.id}/end`, {
        expectedVersion: 1,
        reason: 'Not mine',
      }).expect(403);
      await get(other.owner, `/merchant/stores/${other.storeId}/offers/${code.id}`).expect(404);
      await get(other.owner, `/merchant/stores/${other.storeId}/offers/${mine.id}`).expect(404);
      await post(other.owner, `/merchant/stores/${other.storeId}/offers/${mine.id}/end`, {
        expectedVersion: 1,
      }).expect(404);
      await get(shop.shop.owner, `/merchant/stores/${shop.shop.storeId}/offers/${code.id}`).expect(
        404,
      );
      await get(w.finance, `/admin/promo-codes/${mine.id}`).expect(404);
      const list = await get(
        w.finance,
        `/admin/promo-codes?marketId=${shop.geo.marketId}&limit=1`,
      ).expect(200);
      expect(list.body.data).toHaveLength(1);
    });

    it('above the own-approval budget a second person approves; codes are unique while unfinished', async () => {
      const name = codeName();
      const superAdmin = w.superAdmin;
      const draft = await post(superAdmin, '/admin/promo-codes', {
        marketId: shop.geo.marketId,
        code: name,
        name: 'Big',
        discountType: 'FIXED',
        amountMinor: '100',
        budgetMinor: '1000001',
        perCustomerLimit: 1,
        ...period(),
      }).expect(201);
      const taken = await draftCode(shop.geo.marketId, {}, name).expect(409);
      expect(taken.body.error.code).toBe('PROMO_CODE_IN_USE');
      const activate = (auth: Auth) =>
        post(auth, `/admin/promo-codes/${draft.body.data.id}/activate`, {
          expectedVersion: 0,
          reason: 'Large campaign',
        });
      await activate(w.ops).expect(403);
      expect((await activate(superAdmin).expect(403)).body.error.code).toBe('FOUR_EYES_REQUIRED');
      await activate(financeB).expect(200);
      const stale = await post(financeB, `/admin/promo-codes/${draft.body.data.id}/budget`, {
        expectedVersion: 0,
        reason: 'More',
        budgetMinor: '2000000',
      }).expect(409);
      expect(stale.body.error.code).toBe('VERSION_CONFLICT');
      await post(financeB, `/admin/promo-codes/${draft.body.data.id}/budget`, {
        expectedVersion: 1,
        reason: 'More',
        budgetMinor: '500',
      }).expect(422);
      expect(
        await w.prisma.auditLog.count({
          where: { resourceId: draft.body.data.id, action: { startsWith: 'promotion.' } },
        }),
      ).toBe(2);
    });

    it('one approver never raises a code above the own-approval amount', async () => {
      const raise = async (id: string, expectedVersion: number) => {
        const res = await post(financeB, `/admin/promo-codes/${id}/budget`, {
          expectedVersion,
          reason: 'More',
          budgetMinor: '1000001',
        }).expect(422);
        expect(res.body.error.code).toBe('PROMOTION_RAISE_NEEDS_NEW_CODE');
      };
      const draft = await draftCode(shop.geo.marketId, { budgetMinor: '100000' }).expect(201);
      await raise(draft.body.data.id, 0);
      const active = await promoCode(shop.geo.marketId, { budgetMinor: '100000' });
      await raise(active.id, 1);
      await post(financeB, `/admin/promo-codes/${active.id}/budget`, {
        expectedVersion: 1,
        reason: 'Up to the own-approval amount',
        budgetMinor: '1000000',
      }).expect(200);
    });

    it('staff stop a store offer, and only they lift their own pause', async () => {
      const mine = await offer(shop.shop, { amountMinor: '100' });
      const base = `/merchant/stores/${shop.shop.storeId}/offers/${mine.id}`;
      const staff = (action: string, expectedVersion: number) =>
        post(w.ops, `/admin/store-offers/${mine.id}/${action}`, {
          expectedVersion,
          reason: 'Misleading offer',
        });
      const list = await get(
        w.finance,
        `/admin/store-offers?storeId=${shop.shop.storeId}&status=ACTIVE&marketId=${shop.geo.marketId}`,
      ).expect(200);
      expect(list.body.data.map((o: { id: string }) => o.id)).toContain(mine.id);
      expect(list.body.data[0].storeName).toEqual(expect.any(String));
      await post(w.finance, `/admin/store-offers/${mine.id}/pause`, {
        expectedVersion: 1,
        reason: 'No permission',
      }).expect(403);
      // The store's own pause is taken over.
      await post(shop.shop.owner, `${base}/pause`, { expectedVersion: 1 }).expect(200);
      await staff('release', 2).expect(409);
      const held = await staff('pause', 2).expect(200);
      expect(held.body.data).toMatchObject({ status: 'PAUSED', pausedByStaff: true });
      const refused = await post(shop.shop.owner, `${base}/resume`, { expectedVersion: 3 }).expect(
        409,
      );
      expect(refused.body.error.code).toBe('PROMOTION_PAUSED_BY_STAFF');
      await expect(
        w.prisma
          .$executeRaw`UPDATE promotions SET status = 'ACTIVE', paused_by = NULL, paused_by_staff = false WHERE id = ${mine.id}::uuid`,
      ).rejects.toThrow(/staff paused/);
      for (const action of ['resume', 'activate', 'budget']) {
        await staff(action, 3).expect(404);
      }
      await staff('release', 3).expect(200);
      await post(shop.shop.owner, `${base}/resume`, { expectedVersion: 4 }).expect(200);
      const ended = await staff('end', 5).expect(200);
      expect(ended.body.data.status).toBe('ENDED');
      expect(
        await w.prisma.auditLog.count({
          where: { resourceId: mine.id, action: { startsWith: 'promotion.staff_' } },
        }),
      ).toBe(3);
    });

    it('a customer is told the names of running offers, never money or funding', async () => {
      const other = await workedShop();
      const mine = await offer(other.shop, { amountMinor: '100' });
      const read = () => http().get(`/api/v1/stores/${other.shop.storeId}/offers`);
      expect((await read().expect(200)).body.data).toEqual([
        { id: mine.id, name: expect.any(String), nameAr: null },
      ]);
      await offer(other.shop, { amountMinor: '100', firstOrderOnly: true });
      expect((await read().expect(200)).body.data).toHaveLength(1);
      await post(
        other.shop.owner,
        `/merchant/stores/${other.shop.storeId}/offers/${mine.id}/pause`,
        {
          expectedVersion: mine.version,
        },
      ).expect(200);
      expect((await read().expect(200)).body.data).toEqual([]);
      await http().get(`/api/v1/stores/${mine.id}/offers`).expect(404);
    });

    it('a branch holds at most 30 unfinished offers', async () => {
      const full = await workedShop();
      const base = `/merchant/stores/${full.shop.storeId}/offers`;
      const draft = () =>
        post(full.shop.owner, base, {
          name: 'Offer',
          discountType: 'FIXED',
          amountMinor: '100',
          ...period(),
        });
      const first = await draft().expect(201);
      for (let i = 1; i < 29; i++) await draft().expect(201);
      // Two at once for the last place: one gets it.
      const last = await Promise.all([draft(), draft()]);
      expect(last.map((r) => r.status).sort()).toEqual([201, 422]);
      expect(last.find((r) => r.status === 422)!.body.error.code).toBe('PROMOTION_STORE_LIMIT');
      await post(full.shop.owner, `${base}/${first.body.data.id}/end`, {
        expectedVersion: 0,
      }).expect(200);
      await draft().expect(201);
    });

    it('the code detail shows what each store used', async () => {
      const code = await promoCode(shop.geo.marketId, { perCustomerLimit: 5 });
      const done = await placed(shop, [[shop.a, 1]], code.code);
      await deliver(shop, done.orderId, await platformCourier(shop));
      await placed(shop, [[shop.a, 1]], code.code);
      const gone = await placed(shop, [[shop.a, 1]], code.code);
      await post(gone.c.auth, `/orders/${gone.orderId}/cancel`).expect(200);
      const detail = await get(w.finance, `/admin/promo-codes/${code.id}`).expect(200);
      expect(detail.body.data.stores).toEqual([
        {
          storeId: shop.shop.storeId,
          storeName: expect.any(String),
          uses: 2,
          reservedMinor: '15000',
          spentMinor: '15000',
        },
      ]);
    });

    it('the database itself keeps the terms, the history and the budget', async () => {
      const code = await promoCode(shop.geo.marketId, { budgetMinor: '15000' });
      const t = await placed(shop, [[shop.a, 1]], code.code);
      const raw = (sql: string) => w.prisma.$executeRawUnsafe(sql);
      const promo = (set: string) => raw(`UPDATE promotions SET ${set} WHERE id = '${code.id}'`);
      await expect(promo(`amount_minor = 20000`)).rejects.toThrow();
      await expect(promo(`code = 'OTHERCODE'`)).rejects.toThrow();
      await expect(promo(`budget_minor = 15001, per_customer_limit = 9`)).rejects.toThrow();
      await expect(promo(`budget_minor = 100`)).rejects.toThrow();
      await expect(promo(`reserved_minor = 0`)).rejects.toThrow();
      await expect(raw(`DELETE FROM promotions WHERE id = '${code.id}'`)).rejects.toThrow();
      await expect(
        raw(`DELETE FROM promotion_redemptions WHERE order_id = '${t.orderId}'`),
      ).rejects.toThrow();
      await expect(
        raw(
          `UPDATE promotion_redemptions SET amount_minor = 15001 WHERE order_id = '${t.orderId}'`,
        ),
      ).rejects.toThrow();
      await expect(
        raw(`UPDATE orders SET merchant_discount_minor = 1 WHERE id = '${t.orderId}'`),
      ).rejects.toThrow();
      await expect(
        raw(`UPDATE order_items SET discount_share_minor = 1 WHERE order_id = '${t.orderId}'`),
      ).rejects.toThrow();
    });
  });
});
