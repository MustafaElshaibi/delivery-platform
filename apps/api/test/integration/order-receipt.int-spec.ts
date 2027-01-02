import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { OrderFulfilmentAdapter } from '../../src/modules/ordering/application/order-fulfilment.adapter.js';
import { OnlinePaymentsService } from '../../src/modules/payments/application/online-payments.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, rand } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { onlineWorld, type OnlineWorld } from '../helpers/online-payments.js';

/** T-ORDER-014: the receipt of a delivered order, against the real API and PostgreSQL. */
describe('Order receipt (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let w: OnlineWorld;
  let dispatch: DispatchService;
  let couriers: ReturnType<typeof merchantCouriers>;
  let financeB: Auth;
  let superAdmin: Auth;
  let support: Auth;
  const http = () => w.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  const post = (auth: Auth, path: string, body: object = {}) =>
    http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', key()).send(body);
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);

  type Customer = Awaited<ReturnType<OnlineWorld['world']['customer']>>;
  type Shop = Awaited<ReturnType<OnlineWorld['order']['pricedShop']>>;
  type Courier = { auth: Auth; userId: string; phone?: string };

  interface Receipt {
    number: string;
    currencyExponent: number;
    seller: Record<string, string | null>;
    deliveredBy: string;
    items: {
      productName: string;
      productNameAr: string | null;
      variantName: string | null;
      options: { name: string; priceMinor: string }[];
      quantity: number;
      unitPriceMinor: string;
      lineTotalMinor: string;
    }[];
    discount: { label: string; amountMinor: string } | null;
    totals: Record<string, string>;
    payment: { method: string; paidMinor: string | null };
    refunds: { amountMinor: string; refundedAtLocal: string }[];
  }

  /** Items - discount + fees + tax + rounding = total, and the lines add up to the items. */
  function expectAddsUp(r: Receipt) {
    const t = Object.fromEntries(Object.entries(r.totals).map(([k, v]) => [k, BigInt(v)]));
    expect(r.items.reduce((n, i) => n + BigInt(i.lineTotalMinor), 0n)).toBe(t.itemsSubtotalMinor);
    for (const i of r.items) {
      const unit = i.options.reduce((n, o) => n + BigInt(o.priceMinor), BigInt(i.unitPriceMinor));
      expect(unit * BigInt(i.quantity)).toBe(BigInt(i.lineTotalMinor));
    }
    expect(
      t.itemsSubtotalMinor! -
        t.discountMinor! +
        t.deliveryFeeMinor! +
        t.serviceFeeMinor! +
        t.taxMinor! +
        t.cashRoundingMinor!,
    ).toBe(t.payableMinor);
    expect(r.discount?.amountMinor ?? '0').toBe(r.totals.discountMinor);
  }

  async function shopIn(priced: Shop, name: string, body: object) {
    const category = await post(
      priced.shop.owner,
      `/merchant/stores/${priced.shop.storeId}/categories`,
      { name: `${name} ${rand()}` },
    ).expect(201);
    return (
      await post(priced.shop.owner, `/merchant/stores/${priced.shop.storeId}/products`, {
        categoryId: category.body.data.id,
        name,
        ...body,
      }).expect(201)
    ).body.data;
  }

  interface Line {
    productId: string;
    quantity: number;
    variantId?: string;
    optionIds?: string[];
  }

  /** Cart, address, quote and order; `promoCode` and ONLINE as asked. */
  async function place(
    shop: { shop: { storeId: string } },
    lines: Line[],
    options: {
      promoCode?: string;
      paymentMethod?: string;
      missingItemsPolicy?: string;
      customer?: Customer;
    } = {},
  ) {
    const c = options.customer ?? (await w.world.customer());
    for (const [i, line] of lines.entries()) {
      await post(c.auth, '/cart/items', {
        storeId: shop.shop.storeId,
        ...line,
        ...(i === 0 ? { replaceCart: true } : {}),
      }).expect(201);
    }
    const addressId = (
      await post(c.auth, '/me/addresses', {
        label: 'Secret home label',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: 'Crater, near the old market, blue door',
        location: CRATER,
        marketId: await w.world.storeMarket(shop.shop.storeId),
      }).expect(201)
    ).body.data.id as string;
    const paymentMethod = options.paymentMethod ?? 'CASH';
    const quote = await post(c.auth, '/checkout/quote', {
      addressId,
      paymentMethod,
      ...(options.promoCode ? { promoCode: options.promoCode } : {}),
    }).expect(201);
    const order = await post(c.auth, '/orders', {
      quoteId: quote.body.data.quoteId,
      addressId,
      paymentMethod,
      ...(options.missingItemsPolicy ? { missingItemsPolicy: options.missingItemsPolicy } : {}),
    }).expect(201);
    return {
      c,
      orderId: order.body.data.id as string,
      quote: quote.body.data,
      view: order.body.data,
    };
  }

  const merchant = (shop: { shop: { owner: Auth } }, orderId: string, action: string) =>
    w.order.merchant(shop.shop.owner, orderId, action);

  async function locate(courier: Courier) {
    await http()
      .post('/api/v1/courier/me/location')
      .set(courier.auth)
      .send({ ...near, recordedAt: new Date().toISOString() })
      .expect(200);
  }

  async function prepare(shop: { shop: { owner: Auth } }, orderId: string) {
    for (const step of ['accept', 'start-preparing', 'ready']) {
      await merchant(shop, orderId, step).expect(200);
    }
  }

  const offerTo = async (deliveryId: string) =>
    w.prisma.deliveryOffer.findFirstOrThrow({ where: { deliveryId, status: 'PENDING' } });

  /** Accepted by the courier, prepared and handed over with `over` above (or below) what is due. */
  async function deliver(
    shop: { shop: { owner: Auth } },
    orderId: string,
    courier: Courier,
    options: { over?: bigint; declinedBy?: Courier } = {},
  ) {
    await locate(courier);
    await merchant(shop, orderId, 'accept').expect(200);
    const d = await w.prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await dispatch.startDue(d.id);
    if (options.declinedBy) {
      const first = await offerTo(d.id);
      await post(options.declinedBy.auth, `/courier/offers/${first.id}/decline`).expect(200);
    }
    const offer = await offerTo(d.id);
    // The courier is told how the order is paid, before and after accepting (T-PAYMENT-010).
    const { paymentMethod } = await w.prisma.order.findUniqueOrThrow({ where: { id: orderId } });
    const offered = await get(courier.auth, '/courier/offers/current').expect(200);
    expect(offered.body.data).toMatchObject({ offerId: offer.id, paymentMethod });
    await post(courier.auth, `/courier/offers/${offer.id}/accept`).expect(200);
    const current = await get(courier.auth, '/courier/deliveries/current').expect(200);
    expect(current.body.data).toMatchObject({ deliveryId: d.id, paymentMethod });
    await merchant(shop, orderId, 'start-preparing').expect(200);
    await merchant(shop, orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await post(courier.auth, `/courier/deliveries/${d.id}/${step}`).expect(200);
    }
    const collected = d.expectedCashMinor + (options.over ?? 0n);
    await post(courier.auth, `/courier/deliveries/${d.id}/delivered`, {
      collectedMinor: collected.toString(),
    }).expect(200);
    return collected;
  }

  /** The PDF answer as bytes. */
  const pdf = async (auth: Auth, path: string) => {
    const res = await get(auth, path)
      .buffer(true)
      .parse((r, done) => {
        const parts: Buffer[] = [];
        r.on('data', (part: Buffer) => parts.push(part));
        r.on('end', () => done(null, Buffer.concat(parts)));
      })
      .expect(200)
      .expect('Content-Type', 'application/pdf');
    return { bytes: res.body as Buffer, disposition: String(res.headers['content-disposition']) };
  };

  const receiptOf = async (auth: Auth, orderId: string) => {
    const res = await get(auth, `/orders/${orderId}/receipt`).expect(200);
    expectAddsUp(res.body.data as Receipt);
    return res.body.data as Receipt;
  };

  let priced: Shop;
  let platform: Courier;

  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    process.env.PAYMENT_RETURN_BASE_URL = 'http://localhost:3000';
    app = await createTestApp();
    w = await onlineWorld(app);
    dispatch = app.get(DispatchService);
    couriers = merchantCouriers(w.world);
    financeB = await w.world.staff('FINANCE');
    superAdmin = await w.world.superAdmin();
    support = await w.world.staff('SUPPORT');
    priced = { geo: w.geo, shop: w.shop, productId: w.productId };
    platform = await w.world.courier(w.ops, w.geo.cityId, { online: true, location: near });
    w.fake.setDefaultScenario('session');
  }, 120_000);

  afterAll(async () => {
    await w.cleanup();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
    delete process.env.PAYMENT_RETURN_BASE_URL;
  });

  it('the order list and timeline follow the order, for its customer only (T-DESIGN-007)', async () => {
    const t = await place(priced, [{ productId: priced.productId, quantity: 2 }]);
    const row = async () =>
      (await get(t.c.auth, '/orders').expect(200)).body.data.find(
        (o: { id: string }) => o.id === t.orderId,
      );
    const steps = async () =>
      (await get(t.c.auth, `/orders/${t.orderId}/timeline`).expect(200)).body.data.map(
        (e: { step: string }) => e.step,
      );
    expect(await row()).toMatchObject({
      storeLogoUrl: null,
      items: [{ quantity: 2, name: t.view.items[0].productName }],
      readyAround: null,
      currencyExponent: 2,
    });
    expect((await row()).storeIcon).toEqual(expect.any(String));
    expect(await steps()).toEqual(['PLACED']);

    await merchant(priced, t.orderId, 'accept').expect(200);
    const { prepTimeMinutes } = await w.prisma.store.findUniqueOrThrow({
      where: { id: priced.shop.storeId },
    });
    const accepted = await w.prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: t.orderId, toStatus: 'ACCEPTED' },
    });
    const ready = new Date(accepted.createdAt.getTime() + prepTimeMinutes * 60_000).toISOString();
    expect((await row()).readyAround).toBe(ready);
    const view = await get(t.c.auth, `/orders/${t.orderId}`).expect(200);
    expect(view.body.data.readyAround).toBe(ready);

    await locate(platform);
    const d = await w.prisma.delivery.findFirstOrThrow({ where: { orderId: t.orderId } });
    await dispatch.startDue(d.id);
    await post(platform.auth, `/courier/offers/${(await offerTo(d.id)).id}/accept`).expect(200);
    await merchant(priced, t.orderId, 'start-preparing').expect(200);
    await merchant(priced, t.orderId, 'ready').expect(200);
    expect((await row()).readyAround).toBeNull();
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await post(platform.auth, `/courier/deliveries/${d.id}/${step}`).expect(200);
    }
    await post(platform.auth, `/courier/deliveries/${d.id}/delivered`, {
      collectedMinor: d.expectedCashMinor.toString(),
    }).expect(200);
    expect(await steps()).toEqual([
      'PLACED',
      'ACCEPTED',
      'COURIER_FOUND',
      'PREPARING',
      'READY',
      'COURIER_AT_STORE',
      'ON_THE_WAY',
      'DELIVERED',
    ]);

    // Nothing about who did it, and nobody else may ask.
    const body = (await get(t.c.auth, `/orders/${t.orderId}/timeline`)).body.data;
    expect(Object.keys(body[0]).sort()).toEqual(['at', 'step']);
    const stranger = await w.world.customer();
    await get(stranger.auth, `/orders/${t.orderId}/timeline`).expect(404);
  });

  it('a cash order: seller, lines with options, totals, cash recorded, nothing internal', async () => {
    const product = await shopIn(priced, 'Shawarma', {
      nameAr: 'شاورما',
      priceMinor: '120050',
      variants: [{ name: 'Large', priceMinor: '150025' }],
      optionGroups: [
        {
          name: 'Extras',
          minSelect: 0,
          maxSelect: 1,
          options: [{ name: 'Cheese', priceMinor: '20000' }],
        },
      ],
    });
    const t = await place(priced, [
      {
        productId: product.id,
        variantId: product.variants[0].id,
        optionIds: [product.optionGroups[0].options[0].id],
        quantity: 2,
      },
    ]);
    expect(t.quote).toMatchObject({ deliveryProvider: 'WASSEL' });
    expect(t.quote.storeName).toBe(t.view.seller.storeName);
    expect(t.view.deliveryProvider).toBe('WASSEL');

    const early = await get(t.c.auth, `/orders/${t.orderId}/receipt`).expect(409);
    expect(early.body.error.code).toBe('RECEIPT_NOT_AVAILABLE');
    const earlyMerchant = await get(
      priced.shop.owner,
      `/merchant/orders/${t.orderId}/receipt`,
    ).expect(409);
    expect(earlyMerchant.body.error.code).toBe('RECEIPT_NOT_AVAILABLE');
    const earlyFile = await get(t.c.auth, `/orders/${t.orderId}/receipt/file`).expect(409);
    expect(earlyFile.body.error.code).toBe('RECEIPT_NOT_AVAILABLE');

    const collected = await deliver(priced, t.orderId, platform);
    const r = await receiptOf(t.c.auth, t.orderId);
    expect(r).toMatchObject({
      number: `#${t.view.orderNumber}`,
      currency: 'YER',
      currencyExponent: 2,
      timeZone: 'Asia/Aden',
      deliveredBy: 'WASSEL',
      discount: null,
      payment: { method: 'CASH', paidMinor: collected.toString() },
      refunds: [],
    });
    expect(r.items).toEqual([
      {
        productName: 'Shawarma',
        productNameAr: 'شاورما',
        variantName: 'Large',
        options: [{ groupName: 'Extras', name: 'Cheese', priceMinor: '20000' }],
        quantity: 2,
        unitPriceMinor: '150025',
        lineTotalMinor: '340050',
      },
    ]);
    expect(r.totals.cashRoundingMinor).not.toBe('0');
    expect((r as unknown as { orderedAtLocal: string }).orderedAtLocal).toMatch(
      /^\d{4}-\d\d-\d\d \d\d:\d\d$/,
    );

    // Commission, courier, funding, internal ids and the customer's own data are not on it.
    const text = JSON.stringify(r);
    expect(text).not.toMatch(
      /commission|payout|courier|funded|platformDiscount|merchantDiscount|address|contact/i,
    );
    expect(text).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/i);
    for (const value of [t.c.phone, platform.userId, 'Secret home label', 'blue door']) {
      expect(text).not.toContain(value);
    }

    // The merchant's version is the customer's receipt, nothing more.
    const forStore = await get(priced.shop.owner, `/merchant/orders/${t.orderId}/receipt`).expect(
      200,
    );
    expect(forStore.body.data).toEqual(r);

    // The same receipt as a PDF, for both, in either language.
    const name = `wassel-receipt-${t.view.orderNumber}.pdf`;
    for (const [auth, path] of [
      [t.c.auth, `/orders/${t.orderId}/receipt/file`],
      [priced.shop.owner, `/merchant/orders/${t.orderId}/receipt/file`],
    ] as const) {
      const saved = await pdf(auth, path);
      expect(saved.bytes.toString('latin1', 0, 4)).toBe('%PDF');
      expect(saved.disposition).toBe(`attachment; filename="${name}"`);
      const shown = await pdf(auth, `${path}?language=en&inline=true`);
      expect(shown.bytes.toString('latin1', 0, 4)).toBe('%PDF');
      expect(shown.disposition).toBe(`inline; filename="${name}"`);
      await get(auth, `${path}?language=fr`).expect(400);
    }

    // Renaming the product, the store and the merchant changes nothing already sold.
    await w.prisma.product.update({
      where: { id: product.id },
      data: { name: 'Renamed product', priceMinor: 1n },
    });
    await w.prisma.store.update({
      where: { id: priced.shop.storeId },
      data: { name: 'Renamed store', nameAr: 'متجر جديد' },
    });
    await w.prisma.merchant.update({
      where: { id: priced.shop.merchantId },
      data: { name: 'Renamed merchant' },
    });
    expect(await receiptOf(t.c.auth, t.orderId)).toEqual(r);
    const view = await get(t.c.auth, `/orders/${t.orderId}`).expect(200);
    expect(view.body.data.seller.storeName).toBe(r.seller.storeName);

    // Ownership: another customer, another merchant, staff of another branch.
    const stranger = await w.world.customer();
    await get(stranger.auth, `/orders/${t.orderId}/receipt`).expect(404);
    await get(stranger.auth, `/orders/${t.orderId}/receipt/file`).expect(404);
    const other = await w.order.pricedShop(w.ops);
    await get(other.shop.owner, `/merchant/orders/${t.orderId}/receipt`).expect(404);
    await get(other.shop.owner, `/merchant/orders/${t.orderId}/receipt/file`).expect(404);
    const branch = await couriers.addBranch(w.ops, priced.shop.merchantId, priced.geo.cityId);
    const clerk = await couriers.member(w.ops, priced.shop.merchantId, 'STAFF', [branch]);
    await get(clerk, `/merchant/orders/${t.orderId}/receipt`).expect(404);
    await get(clerk, `/merchant/orders/${t.orderId}/receipt/file`).expect(404);
    const here = await couriers.member(w.ops, priced.shop.merchantId, 'STAFF', [
      priced.shop.storeId,
    ]);
    await get(here, `/merchant/orders/${t.orderId}/receipt`).expect(200);
    await get(t.c.auth, `/merchant/orders/${t.orderId}/receipt`).expect(403);
    await get(priced.shop.owner, `/orders/${t.orderId}/receipt`).expect(403);
  });

  it('the database keeps the seller names as they were written', async () => {
    const t = await place(priced, [{ productId: priced.productId, quantity: 1 }]);
    await expect(
      w.prisma.order.update({ where: { id: t.orderId }, data: { sellerStoreName: 'Other' } }),
    ).rejects.toThrow();
  });

  it('after an amendment: only what was supplied, at the revised totals', async () => {
    // A grocery asks what to do about missing items (D-015) and counts its stock.
    const grocery = await w.world.merchantWithStore(w.ops, w.geo, { kind: 'GROCERY' });
    const shop = { ...priced, shop: grocery };
    const stocked = async (name: string, priceMinor: string) => {
      const product = await shopIn(shop, name, { priceMinor });
      const rows = await get(grocery.owner, `/merchant/stores/${grocery.storeId}/inventory`).expect(
        200,
      );
      const item = rows.body.data.find((r: { productId: string }) => r.productId === product.id);
      await post(
        grocery.owner,
        `/merchant/stores/${grocery.storeId}/inventory/${item.itemId}/adjust`,
        {
          onHand: 10,
          reason: 'Delivery received',
        },
      ).expect(201);
      return product.id as string;
    };
    const milk = await stocked('Milk', '90000');
    const salad = await stocked('Salad', '62475');
    const t = await place(
      shop,
      [
        { productId: milk, quantity: 2 },
        { productId: salad, quantity: 1 },
      ],
      { missingItemsPolicy: 'REMOVE_AND_CONTINUE' },
    );
    const removed = t.view.items.find((i: { productName: string }) => i.productName === 'Salad');
    await post(shop.shop.owner, `/merchant/orders/${t.orderId}/unavailable-items`, {
      expectedStatus: 'PLACED',
      items: [{ orderItemId: removed.orderItemId, unavailableQuantity: 1 }],
    }).expect(200);
    await deliver(shop, t.orderId, platform);
    const r = await receiptOf(t.c.auth, t.orderId);
    expect(r.items.map((i) => [i.productName, i.quantity])).toEqual([['Milk', 2]]);
    expect(r.totals.itemsSubtotalMinor).toBe('180000');
    expect(r.totals.payableMinor).not.toBe(t.view.totals.payableMinor);
  });

  it('a store offer and a platform code are labelled, without saying who pays', async () => {
    const day = 86_400_000;
    const period = {
      startsAt: new Date(Date.now() - 60_000).toISOString(),
      endsAt: new Date(Date.now() + 30 * day).toISOString(),
    };
    const offered = await w.order.pricedShop(w.ops);
    const coded = await w.order.pricedShop(w.ops);
    for (const s of [offered, coded]) {
      await w.order.setPolicy(w.finance, 'promotions.limits', 'MARKET', s.geo.marketId, {
        maxOfferRateBps: 5000,
        maxOfferDays: 60,
        maxOfferAmount: { amountMinor: '10000000', currency: 'YER' },
        maxCodeBudget: { amountMinor: '100000000', currency: 'YER' },
        ownApprovalMaxBudget: { amountMinor: '1000000', currency: 'YER' },
      });
    }
    const base = `/merchant/stores/${offered.shop.storeId}/offers`;
    const draft = await post(offered.shop.owner, base, {
      name: 'Store offer',
      nameAr: 'عرض المتجر',
      discountType: 'FIXED',
      amountMinor: '20000',
      ...period,
    }).expect(201);
    await post(offered.shop.owner, `${base}/${draft.body.data.id}/activate`, {
      expectedVersion: 0,
    }).expect(200);
    const code = `C${rand()}`.toUpperCase().slice(0, 20);
    const promo = await post(w.ops, '/admin/promo-codes', {
      marketId: coded.geo.marketId,
      code,
      name: 'Platform code',
      discountType: 'FIXED',
      amountMinor: '15000',
      budgetMinor: '1000000',
      perCustomerLimit: 1,
      ...period,
    }).expect(201);
    await post(w.finance, `/admin/promo-codes/${promo.body.data.id}/activate`, {
      expectedVersion: 0,
      reason: 'Campaign approved',
    }).expect(200);

    for (const [shop, promoCode, label, amount] of [
      [offered, undefined, 'Store offer', '20000'],
      [coded, code, 'Platform code', '15000'],
    ] as const) {
      const t = await place(shop, [{ productId: shop.productId, quantity: 2 }], {
        ...(promoCode ? { promoCode } : {}),
      });
      const courier = await w.world.courier(w.ops, shop.geo.cityId, {
        online: true,
        location: near,
      });
      await deliver(shop, t.orderId, courier);
      const r = await receiptOf(t.c.auth, t.orderId);
      expect(r.discount).toMatchObject({ label, amountMinor: amount });
      expect(JSON.stringify(r)).not.toMatch(/fundedBy|MERCHANT|PLATFORM/);
    }
  });

  it('short and over collection show what the courier recorded; a refund made is listed', async () => {
    const short = await place(priced, [{ productId: priced.productId, quantity: 1 }]);
    const shortPaid = await deliver(priced, short.orderId, platform, { over: -10_000n });
    const r = await receiptOf(short.c.auth, short.orderId);
    expect(r.payment.paidMinor).toBe(shortPaid.toString());
    expect(BigInt(r.payment.paidMinor!)).toBe(BigInt(r.totals.payableMinor!) - 10_000n);

    const over = await place(priced, [{ productId: priced.productId, quantity: 1 }]);
    const overPaid = await deliver(priced, over.orderId, platform, { over: 7_000n });
    const before = await receiptOf(over.c.auth, over.orderId);
    expect(before.payment.paidMinor).toBe(overPaid.toString());
    expect(before.refunds).toEqual([]);

    // The kept change is owed (four eyes), handed over and confirmed by a second person.
    const held = await get(w.finance, `/admin/couriers/${platform.userId}/cash`).expect(200);
    await post(w.finance, `/admin/couriers/${platform.userId}/cash/close`, {
      countedMinor: held.body.data.heldMinor,
      expectedHeldMinor: held.body.data.heldMinor,
    }).expect(200);
    const proposed = await post(support, `/admin/orders/${over.orderId}/cash-refund-requests`, {
      amountMinor: '7000',
      note: 'Courier kept the change',
    }).expect(201);
    const approved = await post(
      financeB,
      `/admin/refund-requests/${proposed.body.data.id}/approve`,
      {
        expectedVersion: 0,
      },
    ).expect(200);
    const refundId = approved.body.data.refundId as string;
    expect((await receiptOf(over.c.auth, over.orderId)).refunds).toEqual([]);

    const me = await get(w.finance, '/me').expect(200);
    const fileId = randomUUID();
    await w.prisma.storedFile.create({
      data: {
        id: fileId,
        purpose: 'REFUND_EVIDENCE',
        isPublic: false,
        status: 'READY',
        objectKey: `refund-evidence/${fileId}.pdf`,
        contentType: 'application/pdf',
        sizeBytes: 100,
        sha256: 'a'.repeat(64),
        ownerId: me.body.data.id,
        createdById: me.body.data.id,
        uploadExpiresAt: new Date(Date.now() + 60_000),
        completedAt: new Date(),
      },
    });
    const recorded = await post(w.finance, `/admin/refunds/${refundId}/disbursement`, {
      channel: 'CASH_HANDOVER',
      evidenceFileId: fileId,
    }).expect(201);
    await post(superAdmin, `/admin/refund-disbursements/${recorded.body.data.id}/confirm`, {
      expectedVersion: 0,
    }).expect(200);
    const after = await receiptOf(over.c.auth, over.orderId);
    expect(after.refunds).toHaveLength(1);
    // Handed over in cash: rounded up to the market's increment.
    expect(after.refunds[0]!.amountMinor).toBe('7000');
    expect(after.totals).toEqual(before.totals);
  });

  it("who delivered comes from the delivery: the store's own courier, or Wassel", async () => {
    const own = await w.order.pricedShop(w.ops);
    await couriers.setMode(w.ops, own.shop.storeId, 'STORE_ONLY');
    const storeCourier = await couriers.merchantCourier(w.ops, own.shop, { location: near });
    const a = await place(own, [{ productId: own.productId, quantity: 1 }]);
    expect(a.quote.deliveryProvider).toBe('STORE');
    expect(a.view.deliveryProvider).toBe('STORE');
    await deliver(own, a.orderId, storeCourier);
    expect((await receiptOf(a.c.auth, a.orderId)).deliveredBy).toBe('STORE');

    const both = await w.order.pricedShop(w.ops);
    await couriers.setMode(w.ops, both.shop.storeId, 'STORE_FIRST_THEN_PLATFORM');
    const theirs = await couriers.merchantCourier(w.ops, both.shop, { location: near });
    const fallback = await w.world.courier(w.ops, both.geo.cityId, {
      online: true,
      location: near,
    });
    const b = await place(both, [{ productId: both.productId, quantity: 1 }]);
    expect(b.quote.deliveryProvider).toBe('STORE_OR_WASSEL');
    expect(b.view.deliveryProvider).toBe('STORE_OR_WASSEL');
    await deliver(both, b.orderId, fallback, { declinedBy: theirs });
    expect((await receiptOf(b.c.auth, b.orderId)).deliveredBy).toBe('WASSEL');
    // The branch changing its mode later does not change who delivered.
    await couriers.setMode(w.ops, both.shop.storeId, 'STORE_ONLY');
    expect((await receiptOf(b.c.auth, b.orderId)).deliveredBy).toBe('WASSEL');
    const view = await get(b.c.auth, `/orders/${b.orderId}`).expect(200);
    expect(view.body.data.deliveryProvider).toBe('WASSEL');
  });

  it('an online order shows the captured amount', async () => {
    const shop = await w.world.merchantWithStore(w.ops, w.geo);
    await w.enableOnline();
    const product = await shopIn({ ...priced, shop }, 'Kofta online', { priceMinor: '120000' });
    const t = await place({ shop }, [{ productId: product.id, quantity: 1 }], {
      paymentMethod: 'ONLINE',
    });
    await w.checkout(t.c, t.orderId).expect(200);
    const attempt = await w.prisma.paymentAttempt.findFirstOrThrow({
      where: { payment: { orderId: t.orderId } },
    });
    w.fake.pay(w.fake.sessionRefOf(attempt.id));
    await app.get(OnlinePaymentsService).syncAttempt(attempt.id, 'SYSTEM');
    await prepare({ shop }, t.orderId);
    await w.prisma.$transaction((tx) =>
      app.get(OrderFulfilmentAdapter).complete(tx, t.orderId, null, 'PLATFORM'),
    );
    const r = await receiptOf(t.c.auth, t.orderId);
    expect(r.payment).toEqual({ method: 'ONLINE', paidMinor: r.totals.payableMinor });
    expect(r.totals.cashRoundingMinor).toBe('0');
  });

  it('adds up exactly in a currency without minor units', async () => {
    // ISO 4217 test code, added as test reference data (no real exponent-0 currency is seeded).
    const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    try {
      await owner.query(
        `INSERT INTO currencies (code, exponent, name) VALUES ('XTS', 0, 'Test currency')
         ON CONFLICT (code) DO NOTHING`,
      );
    } finally {
      await owner.end();
    }
    const shop = await w.order.pricedShop(w.ops, 'XTS');
    const courier = await w.world.courier(w.ops, shop.geo.cityId, {
      online: true,
      location: near,
    });
    const odd = await shopIn(shop, 'Odd', { priceMinor: '1237' });
    const t = await place(shop, [{ productId: odd.id, quantity: 3 }]);
    const collected = await deliver(shop, t.orderId, courier);
    const r = await receiptOf(t.c.auth, t.orderId);
    expect(r.currencyExponent).toBe(0);
    expect(r.items[0]!.lineTotalMinor).toBe('3711');
    expect(r.totals.cashRoundingMinor).not.toBe('0');
    expect(r.payment.paidMinor).toBe(collected.toString());
  });
});
