import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { merchantCouriers } from '../helpers/merchant-courier.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-DELIVERY-011 (slice A), opening the merchant-courier modes to customers: what is listed, what
 * a quote and an order accept, and which payment methods stay closed (D-014, D-056).
 */
describe('Merchant couriers: browse, quote and order (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let couriers: ReturnType<typeof merchantCouriers>;
  let ops: Auth;
  const http = () => world.http();
  type Customer = Awaited<ReturnType<ReturnType<typeof marketplace>['customer']>>;

  beforeAll(async () => {
    app = await createTestApp();
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    couriers = merchantCouriers(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterAll(async () => {
    await app.close();
  });

  const listed = async (marketId: string): Promise<string[]> =>
    (
      await http()
        .get(`/api/v1/stores?lat=${CRATER.lat}&lng=${CRATER.lng}&marketId=${marketId}`)
        .expect(200)
    ).body.data.map((s: { id: string }) => s.id);

  async function cartAndAddress(storeId: string, productId: string) {
    const c = await world.customer();
    await http()
      .post('/api/v1/cart/items')
      .set(c.auth)
      .send({ storeId, productId, quantity: 1 })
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
          marketId: await world.storeMarket(storeId),
        })
        .expect(201)
    ).body.data.id as string;
    return { customer: c, addressId };
  }

  const quote = (c: Customer, addressId: string, paymentMethod: 'CASH' | 'ONLINE') =>
    http().post('/api/v1/checkout/quote').set(c.auth).send({ addressId, paymentMethod });

  it('STORE_ONLY opens only while an approved courier of the merchant covers the branch', async () => {
    const { geo, shop, productId } = await orders.pricedShop(ops);
    const otherBranch = await couriers.addBranch(ops, shop.merchantId, geo.cityId);
    await couriers.setMode(ops, shop.storeId, 'STORE_ONLY');
    const t = await cartAndAddress(shop.storeId, productId);
    const refused = async () => {
      expect(await listed(geo.marketId)).not.toContain(shop.storeId);
      const res = await quote(t.customer, t.addressId, 'CASH');
      expect([res.status, res.body.error.code]).toEqual([422, 'DELIVERY_UNAVAILABLE']);
    };
    await refused();
    // A courier of another branch, and another merchant's courier, do not open this one.
    await couriers.merchantCourier(ops, shop, { storeIds: [otherBranch] });
    const other = await world.merchantWithStore(ops, geo);
    await couriers.merchantCourier(ops, other);
    await refused();

    const own = await couriers.merchantCourier(ops, shop, { storeIds: [shop.storeId] });
    expect(await listed(geo.marketId)).toContain(shop.storeId);
    const first = await quote(t.customer, t.addressId, 'CASH').expect(201);
    expect(first.body.data).toMatchObject({ payableMinor: '170000' });
    const online = await quote(t.customer, t.addressId, 'ONLINE');
    expect([online.status, online.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    expect(JSON.stringify(online.body.error.details)).toContain('STORE_ONLY');

    // The order re-checks: the courier left between the quote and the order.
    await http()
      .post(`${couriers.base(shop.merchantId)}/${own.userId}/end`)
      .set(shop.owner)
      .send({ reason: 'Season over' })
      .expect(200);
    const order = await http()
      .post('/api/v1/orders')
      .set(t.customer.auth)
      .set('Idempotency-Key', `k-${randomUUID()}`)
      .send({ quoteId: first.body.data.quoteId, addressId: t.addressId, paymentMethod: 'CASH' });
    expect([order.status, order.body.error.code]).toEqual([422, 'DELIVERY_UNAVAILABLE']);
    await refused();
  });

  it('STORE_FIRST is open without couriers; online stays refused (D-056)', async () => {
    const { geo, shop, productId } = await orders.pricedShop(ops);
    await couriers.setMode(ops, shop.storeId, 'STORE_FIRST_THEN_PLATFORM');
    const t = await cartAndAddress(shop.storeId, productId);
    expect(await listed(geo.marketId)).toContain(shop.storeId);
    await quote(t.customer, t.addressId, 'CASH').expect(201);
    const online = await quote(t.customer, t.addressId, 'ONLINE');
    expect([online.status, online.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    expect(JSON.stringify(online.body.error.details)).toContain('STORE_FIRST_THEN_PLATFORM');
  });

  it('the platform cash limit is required where a platform courier can collect, only there', async () => {
    const { geo, shop, productId } = await orders.pricedShop(ops);
    await couriers.merchantCourier(ops, shop);
    const finance = await world.staff('FINANCE');
    await orders.setPolicy(finance, 'courier.cash_limit', 'MARKET', geo.marketId, null);
    const t = await cartAndAddress(shop.storeId, productId);
    for (const mode of ['PLATFORM_ONLY', 'STORE_FIRST_THEN_PLATFORM'] as const) {
      await couriers.setMode(ops, shop.storeId, mode);
      const res = await quote(t.customer, t.addressId, 'CASH');
      expect([res.status, res.body.error.code]).toEqual([422, 'PAYMENT_METHOD_UNAVAILABLE']);
    }
    await couriers.setMode(ops, shop.storeId, 'STORE_ONLY');
    await quote(t.customer, t.addressId, 'CASH').expect(201);
  });
});
