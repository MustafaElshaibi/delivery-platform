import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

/**
 * T-MERCHANT-011: a branch's sales against real PostgreSQL. Orders are placed through the API and
 * then moved in time and state as the database owner, because the application may do neither.
 * Who may read them is covered by authorization-ownership.int-spec.ts.
 */
describe('Store sales (real API + PostgreSQL)', () => {
  const DAY = 86_400_000;
  const MINUTE = 60_000;
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  let owner: pg.Client;
  let timeZone: string;
  /** Stands for whatever gave a discount; who paid it is in the order's own amounts. */
  let offerId: string;

  const sales = async (days: number, auth: Auth = priced.shop.owner, store = priced.shop.storeId) =>
    (
      await world
        .http()
        .get(`/api/v1/merchant/stores/${store}/sales?days=${days}`)
        .set(auth)
        .expect(200)
    ).body.data;

  /** Runs one statement past the triggers that keep orders immutable. */
  async function force(sql: string, values: unknown[]) {
    await owner.query('BEGIN');
    await owner.query("SET LOCAL session_replication_role = 'replica'");
    await owner.query(sql, values);
    await owner.query('COMMIT');
  }

  async function order(
    at: Date,
    status: string,
    options: { quantity?: number; reason?: string; ownOffer?: number; platformCode?: number } = {},
  ) {
    const { orderId } = await orders.placeOrder(priced.shop, priced.productId, {
      quantity: options.quantity ?? 1,
    });
    const own = options.ownOffer ?? 0;
    const platform = options.platformCode ?? 0;
    await force(
      `UPDATE orders SET placed_at = $2, status = $3::"OrderStatus", closed_reason = $4,
              closed_at = CASE WHEN $4::text IS NULL THEN NULL ELSE $2::timestamptz END,
              merchant_discount_minor = $5::bigint, platform_discount_minor = $6::bigint,
              promotion_id = $7, commission_base_minor = items_subtotal_minor - $5::bigint,
              exact_payable_minor = exact_payable_minor - $5::bigint - $6::bigint,
              payable_minor = payable_minor - $5::bigint - $6::bigint
        WHERE id = $1`,
      [
        orderId,
        at,
        status,
        options.reason ?? (status === 'COMPLETED' ? 'DELIVERED' : null),
        own,
        platform,
        own + platform ? offerId : null,
      ],
    );
    await force('UPDATE order_items SET discount_share_minor = $2 WHERE order_id = $1', [
      orderId,
      own + platform,
    ]);
    return orderId;
  }

  const moved = (orderId: string, from: string, to: string, at: Date) =>
    force(
      `INSERT INTO order_status_history (id, order_id, from_status, to_status, actor_type, created_at)
       VALUES ($1, $2, $3::"OrderStatus", $4::"OrderStatus", 'MERCHANT', $5)`,
      [randomUUID(), orderId, from, to, at],
    );

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await owner.connect();
    world = marketplace(app);
    orders = ordering(world);
    priced = await orders.pricedShop(await world.staff('OPS_ADMIN'));

    offerId = (
      await prisma.promotion.create({
        data: {
          marketId: priced.geo.marketId,
          currency: 'YER',
          fundedBy: 'MERCHANT',
          merchantId: priced.shop.merchantId,
          storeId: priced.shop.storeId,
          name: 'Offer',
          discountType: 'FIXED',
          amountMinor: 100n,
          startsAt: new Date(),
          endsAt: new Date(Date.now() + DAY),
          createdBy: randomUUID(),
        },
      })
    ).id;
    const now = Date.now();
    const at = (daysAgo: number, minutes = 0) => new Date(now - daysAgo * DAY + minutes * MINUTE);

    // Today: 1,200.00 plain, and 2,400.00 with 100.00 off by the store.
    const timed = await order(at(0, -30), 'COMPLETED');
    await moved(timed, 'PLACED', 'ACCEPTED', at(0, -28));
    await moved(timed, 'ACCEPTED', 'PREPARING', at(0, -20));
    await moved(timed, 'PREPARING', 'READY', at(0, -10));
    await order(at(0, -5), 'COMPLETED', { quantity: 2, ownOffer: 10_000 });
    // Yesterday: a platform code changes nothing for the store.
    await order(at(1), 'COMPLETED', { platformCode: 20_000 });
    // Two of three left after the store took one out, with 50.00 of its own offer.
    const revised = await order(at(2), 'COMPLETED', { quantity: 3, ownOffer: 7_500 });
    const placed = await prisma.order.findUniqueOrThrow({
      where: { id: revised },
      include: { items: true },
    });
    await prisma.orderRevision.create({
      data: {
        orderId: revised,
        promotionId: offerId,
        revisionNumber: 1,
        lines: [
          {
            orderItemId: placed.items[0]!.id,
            quantity: 2,
            lineTotalMinor: '240000',
            discountShareMinor: '5000',
          },
        ],
        itemsSubtotalMinor: 240_000n,
        merchantDiscountMinor: 5_000n,
        platformDiscountMinor: 0n,
        commissionBaseMinor: 235_000n,
        commissionMinor: 23_500n,
        deliveryFeeMinor: placed.deliveryFeeMinor,
        serviceFeeMinor: 0n,
        taxMinor: 0n,
        exactPayableMinor: 285_000n,
        cashRoundingMinor: 0n,
        payableMinor: 285_000n,
        reasonCode: 'UNAVAILABLE_ITEMS_REMOVED',
        actorId: placed.customerId,
      },
    });
    await order(at(3), 'REJECTED', { reason: 'TOO_BUSY' });
    await order(at(3), 'EXPIRED', { reason: 'ACCEPTANCE_TIMEOUT' });
    await order(at(3), 'CANCELLED', { reason: 'SUSPECTED_FRAUD' });
    await order(at(3), 'FULFILLMENT_FAILED', { reason: 'RETURNED_TO_STORE' });
    await order(at(0, -1), 'PREPARING');
    // The week before: one inside it, one later on its last day than it is now.
    await order(at(7, -5), 'COMPLETED');
    await order(at(7, 60), 'COMPLETED');
    // Never placed (an unpaid online order).
    const unpaid = await order(at(1), 'CANCELLED', { reason: 'PAYMENT_TIMEOUT' });
    await force('UPDATE orders SET placed_at = NULL WHERE id = $1', [unpaid]);

    // The clock of the branch stands near noon whenever this runs, so no order above falls on
    // the other side of midnight.
    const offset = 12 - new Date(now).getUTCHours();
    timeZone = `Etc/GMT${offset > 0 ? '-' : '+'}${Math.abs(offset)}`;
    await prisma.city.update({ where: { id: priced.geo.cityId }, data: { timezone: timeZone } });
  }, 120_000);

  afterAll(async () => {
    await owner.end();
    await app.close();
  });

  it('counts goods of delivered orders as finally agreed, after the store’s own offers', async () => {
    const s = await sales(7);
    expect(s).toMatchObject({ days: 7, timezone: timeZone, currency: { code: 'YER' } });
    expect(s.current).toEqual({
      placed: 9,
      delivered: 4,
      rejected: 1,
      unanswered: 1,
      cancelled: 1,
      notDelivered: 1,
      open: 1,
      // 120,000 + (240,000 − 10,000) + 120,000 + (240,000 − 5,000)
      salesMinor: '705000',
      averageOrderMinor: '176250',
      ownOffersMinor: '15000',
      answerSeconds: 120,
      prepareSeconds: 600,
    });
  });

  it('compares with the period before up to the same time of day', async () => {
    const { previous } = await sales(7);
    expect(previous).toMatchObject({
      placed: 1,
      delivered: 1,
      salesMinor: '120000',
      averageOrderMinor: '120000',
      answerSeconds: null,
      prepareSeconds: null,
    });
  });

  it('lists every day and hour on the branch’s clock, and they add up', async () => {
    const s = await sales(7);
    const days = s.byDay as {
      date: string;
      placed: number;
      delivered: number;
      salesMinor: string;
    }[];
    const today = new Intl.DateTimeFormat('en-CA', { timeZone }).format(new Date());
    expect(days).toHaveLength(7);
    expect(days.at(-1)).toEqual({ date: today, placed: 3, delivered: 2, salesMinor: '350000' });
    expect(days.map((d) => d.placed)).toEqual([0, 0, 0, 4, 1, 1, 3]);
    expect(days.reduce((sum, d) => sum + BigInt(d.salesMinor), 0n)).toBe(705_000n);
    const hours = s.byHour as { hour: number; placed: number }[];
    expect(hours.map((h) => h.hour)).toEqual([...Array(24).keys()]);
    expect(hours.reduce((sum, h) => sum + h.placed, 0)).toBe(9);
    expect(hours.filter((h) => h.placed > 0).every((h) => h.hour >= 11 && h.hour <= 12)).toBe(true);
  });

  it('adds up the products to the sales, and names only the store’s own refusals', async () => {
    const s = await sales(7);
    expect(s.products).toEqual([
      { name: 'Kofta', nameAr: null, quantity: 6, salesMinor: '705000' },
    ]);
    expect(s.rejections).toEqual([{ reason: 'TOO_BUSY', count: 1 }]);
    expect(JSON.stringify(s)).not.toContain('SUSPECTED_FRAUD');
  });

  it('today alone, and longer periods', async () => {
    const today = await sales(1);
    expect(today.byDay).toHaveLength(1);
    expect(today.current).toMatchObject({ placed: 3, delivered: 2, salesMinor: '350000' });
    expect(today.previous).toMatchObject({ placed: 1, salesMinor: '120000' });
    const month = await sales(30);
    expect(month.byDay).toHaveLength(30);
    expect(month.current).toMatchObject({ placed: 11, delivered: 6, salesMinor: '945000' });
  });

  it('a branch without orders has zeros and no averages', async () => {
    const other = await world.merchantWithStore(await world.staff('OPS_ADMIN'), priced.geo);
    const s = await sales(7, other.owner, other.storeId);
    expect(s.current).toMatchObject({ placed: 0, salesMinor: '0', averageOrderMinor: null });
    expect(s.products).toEqual([]);
    expect(s.byDay).toHaveLength(7);
  });

  it('refuses any other period', async () => {
    for (const query of ['', '?days=0', '?days=8', '?days=all', '?days=7&from=2026-01-01']) {
      await world
        .http()
        .get(`/api/v1/merchant/stores/${priced.shop.storeId}/sales${query}`)
        .set(priced.shop.owner)
        .expect(400);
    }
  });
});
