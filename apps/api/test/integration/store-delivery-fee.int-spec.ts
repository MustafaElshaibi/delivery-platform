import type { INestApplication } from '@nestjs/common';
import { PricingRulesService } from '../../src/modules/pricing/pricing.public.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

interface Card {
  id: string;
  name: string;
  deliveryFeeMinor?: string | null;
}

/** T-PRICING-006: the delivery fee on a store card is the one a quote charges. */
describe('Delivery fee on store cards (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let finance: Auth;
  const http = () => world.http();

  const fee = (scope: string, scopeId: string, minor: string, extra: object = {}) =>
    http()
      .post('/api/v1/admin/pricing/delivery-fee-rules')
      .set(finance)
      .send({ scope, scopeId, deliveryFeeMinor: minor, fixture: true, ...extra })
      .expect(201);
  const near = async (marketId: string, extra: object = {}) =>
    (
      await http()
        .get('/api/v1/stores')
        .query({ ...CRATER, marketId, ...extra })
        .expect(200)
    ).body.data as Card[];
  const feeOf = async (marketId: string, storeId: string) =>
    (await near(marketId)).find((c) => c.id === storeId)!.deliveryFeeMinor;
  /** A test market comes with fees: end them, so that each case sets its own. */
  const endFees = (marketId: string) =>
    prisma.$executeRaw`UPDATE pricing_rules SET valid_until = clock_timestamp()
      WHERE market_id = ${marketId}::uuid AND valid_until IS NULL`;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    finance = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('is the fee of the quote, on every list, and absent without a delivery point', async () => {
    const orders = ordering(world);
    const { geo, shop, productId } = await orders.pricedShop(ops);
    const placed = await orders.placeOrder(shop, productId);
    const order = await prisma.order.findUniqueOrThrow({ where: { id: placed.orderId } });
    const expected = order.deliveryFeeMinor.toString();
    expect(expected).toBe('50000');

    expect(await feeOf(geo.marketId, shop.storeId)).toBe(expected);
    expect((await near(geo.marketId, { limit: 10 }))[0]!.deliveryFeeMinor).toBe(expected);
    const found = await http()
      .get('/api/v1/search')
      .query({ ...CRATER, marketId: geo.marketId, q: 'Kofta' })
      .expect(200);
    expect(found.body.data[0].store.deliveryFeeMinor).toBe(expected);
    await http()
      .put(`/api/v1/me/favourite-stores/${shop.storeId}`)
      .set(placed.customer.auth)
      .expect(200);
    const favourites = await http()
      .get('/api/v1/me/favourite-stores')
      .set(placed.customer.auth)
      .query({ ...CRATER, marketId: geo.marketId })
      .expect(200);
    expect(favourites.body.data[0].deliveryFeeMinor).toBe(expected);

    const page = await http().get(`/api/v1/stores/${shop.storeId}`).expect(200);
    expect(page.body.data).not.toHaveProperty('deliveryFeeMinor');
  });

  it('follows the precedence of the rules, branch by branch', async () => {
    const g = await world.geography(ops);
    const [plain, own, group] = [
      await world.merchantWithStore(ops, g),
      await world.merchantWithStore(ops, g),
      await world.merchantWithStore(ops, g),
    ];
    await endFees(g.marketId);
    expect(await feeOf(g.marketId, plain.storeId)).toBeNull();

    await fee('MARKET', g.marketId, '100');
    expect(await feeOf(g.marketId, plain.storeId)).toBe('100');
    await fee('CITY', g.cityId, '200');
    expect(await feeOf(g.marketId, plain.storeId)).toBe('200');
    await fee('SERVICE_AREA', g.areaId, '300');
    // Every test branch is in the zone it serves: a pair from the zone to itself applies.
    await fee('ZONE_PAIR', g.areaId, '400', { originAreaId: g.areaId });
    await fee('MERCHANT', group.merchantId, '500');
    await fee('STORE', own.storeId, '0');

    const cards = new Map((await near(g.marketId)).map((c) => [c.id, c.deliveryFeeMinor]));
    expect(cards.get(plain.storeId)).toBe('400');
    expect(cards.get(group.storeId)).toBe('500');
    expect(cards.get(own.storeId)).toBe('0');

    const rules = app.get(PricingRulesService);
    for (const s of [plain, own, group]) {
      const quoted = await rules.resolveDeliveryFee(
        {
          storeId: s.storeId,
          merchantId: s.merchantId,
          serviceAreaId: g.areaId,
          cityId: g.cityId,
          marketId: g.marketId,
          storeKind: 'RESTAURANT',
          originAreaId: g.areaId,
        },
        'YER',
        new Date(),
      );
      expect(cards.get(s.storeId)).toBe(quoted.fee.minor.toString());
    }
  });

  it('ignores a pair from another zone, a later rule and an ended one', async () => {
    const g = await world.geography(ops);
    const s = await world.merchantWithStore(ops, g);
    await endFees(g.marketId);
    await fee('MARKET', g.marketId, '100');
    // A zone of the same city that the branch is not in.
    const [other] = await prisma.$queryRaw<{ id: string }[]>`
      INSERT INTO service_areas (city_id, name, boundary, status)
      SELECT city_id, name || ' origin', boundary, 'INACTIVE'::"GeoStatus"
        FROM service_areas WHERE id = ${g.areaId}::uuid RETURNING id`;
    await fee('ZONE_PAIR', g.areaId, '900', { originAreaId: other!.id });
    await fee('CITY', g.cityId, '800', {
      validFrom: new Date(Date.now() + 3_600_000).toISOString(),
    });
    const ended = await fee('STORE', s.storeId, '700');
    expect(await feeOf(g.marketId, s.storeId)).toBe('700');
    await prisma.pricingRule.update({
      where: { id: ended.body.data.id as string },
      data: { validUntil: new Date() },
    });
    expect(await feeOf(g.marketId, s.storeId)).toBe('100');
  });
});
