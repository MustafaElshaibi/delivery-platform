import { randomUUID } from 'node:crypto';
import { type Auth, CRATER, type marketplace } from './marketplace.js';

type World = ReturnType<typeof marketplace>;

/**
 * Ordering fixtures for Phase 6 suites: a priced market (development fixture rules, never used
 * in production), a restaurant with one product, and cash orders placed through the real API.
 */
export function ordering(world: World) {
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  /** Sets a policy override at one scope through the admin API (reads the revision first). */
  async function setPolicy(
    auth: Auth,
    key: string,
    scope: 'PLATFORM' | 'MARKET' | 'CITY' | 'STORE' | 'COURIER' | 'MERCHANT',
    subjectId: string | null,
    value: object | null,
  ) {
    const path = `/api/v1/admin/policies/${key}/scopes/${scope}${subjectId ? `?subjectId=${subjectId}` : ''}`;
    const current = await http().get(path).set(auth).expect(200);
    return http()
      .put(path)
      .set(auth)
      .send({
        value,
        reason: 'Integration test setting',
        expectedRevision: current.body.data.revision,
      })
      .expect(200);
  }

  async function pricedShop(ops: Auth, currency = 'YER') {
    const finance = await world.staff('FINANCE');
    const geo = await world.geography(ops, currency);
    await http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope: 'MARKET', scopeId: geo.marketId, deliveryFeeMinor: '50000', fixture: true })
      .expect(201);
    await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(finance)
      .send({
        scope: 'MARKET',
        scopeId: geo.marketId,
        strategy: 'PERCENTAGE',
        rateBps: 1000,
        fixture: true,
      })
      .expect(201);
    // Policies of this test market (ADR-0012): a fixture cash limit (cash deliveries need one,
    // D-012) and a lead time equal to the 15-min preparation, so the search starts at acceptance.
    await world.marketCashLimit(finance, geo.marketId, currency);
    await setPolicy(ops, 'dispatch.timing', 'MARKET', geo.marketId, {
      leadTimeMinutes: 15,
      offerTtlSeconds: 45,
      locationMaxAgeSeconds: 120,
    });
    const shop = await world.merchantWithStore(ops, geo);
    const cat = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/categories`)
      .set(shop.owner)
      .send({ name: 'Mains' })
      .expect(201);
    const product = await http()
      .post(`/api/v1/merchant/stores/${shop.storeId}/products`)
      .set(shop.owner)
      .send({ categoryId: cat.body.data.id, name: 'Kofta', priceMinor: '120000' })
      .expect(201);
    return { geo, shop, productId: product.body.data.id as string };
  }

  /** A new customer places one cash order (1 × 1,200.00 + 500.00 delivery = 1,700.00 YER). */
  async function placeOrder(
    shop: { storeId: string },
    productId: string,
    extra: {
      quantity?: number;
      missingItemsPolicy?: string;
      /** Drop-off point (default Crater, where the test branch is). */
      location?: { lat: number; lng: number };
      /** An existing customer (default: a new one). */
      customer?: Awaited<ReturnType<World['customer']>>;
      /** The note the customer says they will pay with. */
      paysWithMinor?: string;
      deliveryInstructions?: string[];
    } = {},
  ) {
    const c = extra.customer ?? (await world.customer());
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId: shop.storeId, productId, quantity: extra.quantity ?? 1 })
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
          details: 'Crater, near the old market, blue door',
          location: extra.location ?? CRATER,
          marketId: await world.storeMarket(shop.storeId),
        })
        .expect(201)
    ).body.data.id as string;
    const quote = await http()
      .post('/api/v1/checkout/quote')
      .set(c.auth)
      .send({ addressId, paymentMethod: 'CASH' })
      .expect(201);
    const order = await http()
      .post('/api/v1/orders')
      .set(c.auth)
      .set('Idempotency-Key', key())
      .send({
        quoteId: quote.body.data.quoteId,
        addressId,
        paymentMethod: 'CASH',
        ...(extra.missingItemsPolicy ? { missingItemsPolicy: extra.missingItemsPolicy } : {}),
        ...(extra.paysWithMinor ? { customerPaysWithMinor: extra.paysWithMinor } : {}),
        ...(extra.deliveryInstructions ? { deliveryInstructions: extra.deliveryInstructions } : {}),
      })
      .expect(201);
    return {
      customer: c,
      orderId: order.body.data.id as string,
      orderNumber: order.body.data.orderNumber as string,
    };
  }

  /** Merchant action with a fresh Idempotency-Key. */
  const merchant = (owner: Auth, orderId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/merchant/orders/${orderId}/${action}`)
      .set(owner)
      .set('Idempotency-Key', key())
      .send(body);

  return { setPolicy, pricedShop, placeOrder, merchant, key };
}
