import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import {
  STAFF_WORK,
  type StaffWorkKey,
} from '../../src/platform/staff-work/staff-work.registry.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

interface Overview {
  generatedAt: string;
  work: { key: StaffWorkKey; count: number; urgent?: number }[];
  markets: {
    marketId: string;
    timezone: string;
    open: number;
    couriersOnline: number;
    days: { date: string; placed: number; completed: number; unsuccessful: number }[];
  }[];
}

/**
 * T-WEB-018: the staff overview. The test database is shared, so work is compared before and
 * after, and orders are counted in a market of this suite's own.
 */
describe('Staff overview (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  let finance: Auth;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;

  const read = async (auth: Auth) =>
    (await http().get('/api/v1/admin/overview').set(auth).expect(200)).body.data as Overview;
  const waiting = async (auth: Auth, work: StaffWorkKey) =>
    (await read(auth)).work.find((w) => w.key === work)!;
  const market = async (auth = ops) =>
    (await read(auth)).markets.find((m) => m.marketId === priced.geo.marketId)!;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    finance = await world.staff('FINANCE');
    priced = await orders.pricedShop(ops);
  }, 120_000);

  afterAll(async () => {
    await app.close();
  });

  it('names only the work the role may do, in one order', async () => {
    const keys = async (auth: Auth) => (await read(auth)).work.map((w) => w.key);
    expect(await keys(support)).toEqual([
      'ORDERS_UNANSWERED',
      'ORDERS_LATE',
      'DELIVERIES_NO_COURIER',
      'DELIVERIES_CODE_LOCKED',
      'DELIVERIES_FAILED',
      'TICKETS_UNASSIGNED',
      'TICKETS_MINE',
    ]);
    expect(await keys(ops)).toEqual([
      'ORDERS_UNANSWERED',
      'ORDERS_LATE',
      'DELIVERIES_NO_COURIER',
      'DELIVERIES_CODE_LOCKED',
      'DELIVERIES_FAILED',
      'TICKETS_UNASSIGNED',
      'TICKETS_MINE',
      'STORE_APPLICATIONS',
      'COURIER_APPLICATIONS',
      'FAILED_JOBS',
    ]);
    expect(await keys(finance)).toEqual([
      'ORDERS_UNANSWERED',
      'ORDERS_LATE',
      'REFUND_REQUESTS',
      'CASH_REFUNDS',
      'PAYMENT_CASES',
      'CASH_DIFFERENCES',
      'COMPENSATION',
      'COURIER_ADDITIONS',
      'STATEMENTS',
      'PAYOUTS_TO_APPROVE',
      'PAYOUTS_TO_SEND',
      'PAYOUT_CASES',
      'PAYOUT_DESTINATIONS',
      'COLLECTIONS',
      'ADJUSTMENTS',
    ]);
    // Everything the contract names is registered.
    expect(await keys(await world.superAdmin())).toEqual([...STAFF_WORK]);
  });

  it('counts an order while the store has not answered, then under way, then finished', async () => {
    // Orders other suites left waiting would reach their deadline or reminder between two counts.
    const later = new Date(Date.now() + 3600_000);
    await prisma.order.updateMany({
      where: { status: 'PLACED', acceptanceDeadline: { gt: new Date() } },
      data: { acceptanceDeadline: later, reminderAt: later },
    });
    const before = await waiting(support, 'ORDERS_UNANSWERED');
    expect(await market()).toMatchObject({ timezone: 'Asia/Aden', open: 0, couriersOnline: 0 });

    const { orderId } = await orders.placeOrder(priced.shop, priced.productId, {});
    expect((await waiting(support, 'ORDERS_UNANSWERED')).count).toBe(before.count + 1);
    const placed = await market();
    expect(placed.open).toBe(1);
    expect(placed.days).toHaveLength(7);
    expect(placed.days.at(-1)).toMatchObject({ placed: 1, completed: 0, unsuccessful: 0 });
    const aden = new Intl.DateTimeFormat('en-CA', { timeZone: 'Asia/Aden' }).format(new Date());
    expect(placed.days.at(-1)!.date).toBe(aden);

    // Past its reminder time it is urgent as well.
    const urgent = (await waiting(support, 'ORDERS_UNANSWERED')).urgent!;
    await prisma.order.update({ where: { id: orderId }, data: { reminderAt: new Date(0) } });
    expect((await waiting(support, 'ORDERS_UNANSWERED')).urgent).toBe(urgent + 1);

    await orders.merchant(priced.shop.owner, orderId, 'accept').expect(200);
    expect((await waiting(support, 'ORDERS_UNANSWERED')).count).toBe(before.count);
    expect((await market()).open).toBe(1);

    await http()
      .post(`/api/v1/admin/orders/${orderId}/cancel`)
      .set(ops)
      .set('Idempotency-Key', key())
      .send({
        reasonCode: 'STORE_CANNOT_FULFIL',
        note: 'Overview test',
        inventory: 'RELEASE',
        expectedStatus: 'ACCEPTED',
      })
      .expect(200);
    const after = await market();
    expect(after.open).toBe(0);
    expect(after.days.at(-1)).toMatchObject({ placed: 1, completed: 0, unsuccessful: 1 });
  });

  it('a day begins at midnight on the market’s clock', async () => {
    const { orderId } = await orders.placeOrder(priced.shop, priced.productId, {});
    const today = (await market()).days.at(-1)!.date;
    const midnight = new Date(`${today}T00:00:00+03:00`).getTime();
    const placedAt = (at: number) =>
      prisma.order.update({ where: { id: orderId }, data: { placedAt: new Date(at) } });
    const [yesterday, day] = (await market()).days.slice(-2);

    await placedAt(midnight);
    expect((await market()).days.slice(-2).map((d) => d.placed)).toEqual([
      yesterday!.placed,
      day!.placed,
    ]);
    await placedAt(midnight - 1);
    expect((await market()).days.slice(-2).map((d) => d.placed)).toEqual([
      yesterday!.placed + 1,
      day!.placed - 1,
    ]);
  });

  it('splits tickets into those nobody took and the caller’s own', async () => {
    const other = await world.staff('SUPPORT');
    const me = (await http().get('/api/v1/me').set(support).expect(200)).body.data.id as string;
    const none = await waiting(support, 'TICKETS_UNASSIGNED');
    const customer = await world.customer();
    const post = (auth: Auth, path: string, body: object) =>
      http().post(`/api/v1${path}`).set(auth).set('Idempotency-Key', key()).send(body);
    const ticket = (
      await post(customer.auth, '/support/tickets', {
        category: 'OTHER',
        subject: 'Overview',
        body: 'Please look',
      }).expect(201)
    ).body.data as { id: string };
    expect((await waiting(support, 'TICKETS_UNASSIGNED')).count).toBe(none.count + 1);
    expect(await waiting(support, 'TICKETS_MINE')).toMatchObject({ count: 0 });

    const { version } = (
      await http().get(`/api/v1/admin/support/tickets/${ticket.id}`).set(support).expect(200)
    ).body.data;
    await post(support, `/admin/support/tickets/${ticket.id}/assign`, {
      assigneeId: me,
      expectedVersion: version,
    }).expect(200);
    expect((await waiting(support, 'TICKETS_UNASSIGNED')).count).toBe(none.count);
    expect((await waiting(support, 'TICKETS_MINE')).count).toBe(1);
    expect((await waiting(other, 'TICKETS_MINE')).count).toBe(0);
  });

  it('does not count for a person what they proposed themselves (four eyes)', async () => {
    const second = await world.staff('FINANCE');
    const courier = await world.courier(ops, priced.geo.cityId, {
      online: true,
      location: { lat: CRATER.lat + 0.002, lng: CRATER.lng },
    });
    expect((await market()).couriersOnline).toBe(1);
    const { orderId } = await orders.placeOrder(priced.shop, priced.productId, {});
    await orders.merchant(priced.shop.owner, orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: delivery.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);

    const own = await waiting(finance, 'COURIER_ADDITIONS');
    const others = await waiting(second, 'COURIER_ADDITIONS');
    await http()
      .post(`/api/v1/admin/deliveries/${delivery.id}/courier-pay-additions`)
      .set(finance)
      .send({
        marketId: priced.geo.marketId,
        kind: 'BONUS',
        amountMinor: '7000',
        reason: 'Overview test',
      })
      .expect(201);
    expect((await waiting(finance, 'COURIER_ADDITIONS')).count).toBe(own.count);
    expect((await waiting(second, 'COURIER_ADDITIONS')).count).toBe(others.count + 1);
  });
});
