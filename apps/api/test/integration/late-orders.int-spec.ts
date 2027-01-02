import type { INestApplication } from '@nestjs/common';
import pg from 'pg';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

interface LateRow {
  id: string;
  minutesLate: number;
  latest: string;
  storePhone: string | null;
}

/** D-175: staff see the orders past their arrival time, and couriers see when one is due. */
describe('Late orders (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let priced: Awaited<ReturnType<ReturnType<typeof ordering>['pricedShop']>>;
  const made: string[] = [];
  const http = () => world.http();
  const DAY = 24 * 60;

  /** Database-owner work a test needs and the application may never do. */
  async function asOwner(sql: string, values: unknown[]): Promise<void> {
    const client = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
    await client.connect();
    try {
      await client.query('BEGIN');
      await client.query("SET LOCAL session_replication_role = 'replica'");
      await client.query(sql, values);
      await client.query('COMMIT');
    } finally {
      await client.end();
    }
  }

  /** The clock moves on an order: it was accepted this many minutes earlier than it was. */
  const acceptedEarlier = (orderId: string, minutes: number) =>
    asOwner(
      `UPDATE order_status_history SET created_at = created_at - make_interval(mins => $2)
        WHERE order_id = $1 AND to_status = 'ACCEPTED'`,
      [orderId, minutes],
    );

  async function order(accept = true) {
    const placed = await orders.placeOrder(priced.shop, priced.productId);
    made.push(placed.orderId);
    if (accept) await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    return placed;
  }

  const list = async (auth: Auth) =>
    (await http().get('/api/v1/admin/orders/late').set(auth).expect(200)).body.data as {
      items: LateRow[];
      storePhoneVisible: boolean;
      truncated: boolean;
    };
  const mine = async (auth: Auth = ops) =>
    (await list(auth)).items.filter((o) => made.includes(o.id));
  const counted = async () =>
    (await http().get('/api/v1/admin/overview').set(ops).expect(200)).body.data.work.find(
      (w: { key: string }) => w.key === 'ORDERS_LATE',
    ).count as number;
  const isLate = async (orderId: string) =>
    (await http().get(`/api/v1/admin/orders/${orderId}`).set(ops).expect(200)).body.data.arrival
      ?.isLate as boolean | undefined;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    priced = await orders.pricedShop(ops);
    await http()
      .patch(`/api/v1/merchant/stores/${priced.shop.storeId}`)
      .set(priced.shop.owner)
      .send({ phone: '+967770000222' })
      .expect(200);
  }, 120_000);

  afterAll(async () => {
    // Without an arrival time these never count as late again.
    await asOwner(
      `UPDATE orders SET arrival_from_minutes = NULL, arrival_to_minutes = NULL
        WHERE id = ANY($1::uuid[])`,
      [made],
    );
    await app.close();
  });

  it('lists the open orders past their arrival time, the most late first', async () => {
    const before = await counted();
    // Days late, so they lead the list whatever other suites left in this database.
    const late = await order();
    const later = await order();
    const preparing = await order();
    const onTime = await order();
    await orders.merchant(priced.shop.owner, preparing.orderId, 'start-preparing').expect(200);
    await acceptedEarlier(late.orderId, 30 * DAY);
    await acceptedEarlier(later.orderId, 40 * DAY);
    await acceptedEarlier(preparing.orderId, 20 * DAY);

    const ids = [later.orderId, late.orderId, preparing.orderId];
    const rows = await mine();
    expect(rows.map((o) => o.id)).toEqual(ids);
    expect(await counted()).toBe(before + 3);
    const all = await list(ops);
    if (!all.truncated) expect(await counted()).toBe(all.items.length);
    // Exactly these fields: no customer data.
    expect(Object.keys(rows[0]!).sort()).toEqual([
      'courierName',
      'deliveryStatus',
      'id',
      'latest',
      'minutesLate',
      'orderNumber',
      'status',
      'storeId',
      'storeName',
      'storePhone',
    ]);
    expect(rows[0]).toMatchObject({
      status: 'ACCEPTED',
      storeId: priced.shop.storeId,
      storePhone: '+967770000222',
      courierName: null,
    });
    expect(rows[2]).toMatchObject({ status: 'PREPARING' });
    const accepted = await prisma.orderStatusHistory.findFirstOrThrow({
      where: { orderId: later.orderId, toStatus: 'ACCEPTED' },
    });
    const { arrivalToMinutes } = await prisma.order.findUniqueOrThrow({
      where: { id: later.orderId },
    });
    const latest = accepted.createdAt.getTime() + arrivalToMinutes! * 60_000;
    expect(Date.parse(rows[0]!.latest)).toBe(latest);
    const minutes = (Date.now() - latest) / 60_000;
    expect(Math.abs(rows[0]!.minutesLate - minutes)).toBeLessThan(2);
    for (const id of ids) expect(await isLate(id)).toBe(true);
    expect(await isLate(onTime.orderId)).toBe(false);
  });

  it('leaves out orders that are not late, have ended or have no arrival time', async () => {
    const notYet = await order();
    const unanswered = await order(false);
    const forLater = await order();
    const completed = await order();
    const cancelled = await order();
    const old = await order();
    await orders.setPolicy(ops, 'order.arrival', 'MARKET', priced.geo.marketId, {
      enabled: false,
      minutesPerKm: 4,
      handoverMinutes: 8,
      rangeMinutes: 10,
    });
    const switchedOff = await order();
    await orders.setPolicy(ops, 'order.arrival', 'MARKET', priced.geo.marketId, null);
    for (const o of [forLater, completed, cancelled, old, switchedOff]) {
      await acceptedEarlier(o.orderId, 30 * DAY);
    }
    // One minute short of its latest time.
    const { arrivalToMinutes } = await prisma.order.findUniqueOrThrow({
      where: { id: notYet.orderId },
    });
    await acceptedEarlier(notYet.orderId, arrivalToMinutes! - 1);
    await asOwner(
      `UPDATE orders SET window_start = now() + interval '1 hour',
              window_end = now() + interval '2 hours', window_time_zone = 'Asia/Aden',
              travel_allowance_minutes = 20, cancellation_deadline = now(),
              arrival_from_minutes = NULL, arrival_to_minutes = NULL
        WHERE id = $1`,
      [forLater.orderId],
    );
    await asOwner(`UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1`, [
      completed.orderId,
    ]);
    await asOwner(
      `UPDATE orders SET arrival_from_minutes = NULL, arrival_to_minutes = NULL WHERE id = $1`,
      [old.orderId],
    );
    await http()
      .post(`/api/v1/admin/orders/${cancelled.orderId}/cancel`)
      .set(ops)
      .set('Idempotency-Key', orders.key())
      .send({
        reasonCode: 'STORE_CANNOT_FULFIL',
        note: 'Late orders test',
        inventory: 'RELEASE',
        expectedStatus: 'ACCEPTED',
      })
      .expect(200);

    const listed = (await mine()).map((o) => o.id);
    for (const o of [notYet, unanswered, forLater, completed, cancelled, old, switchedOff]) {
      expect(listed).not.toContain(o.orderId);
    }
    expect(await isLate(notYet.orderId)).toBe(false);
    expect(await isLate(forLater.orderId)).toBeUndefined();
    expect(await isLate(switchedOff.orderId)).toBeUndefined();
  });

  it('is for staff with orders.read; the store phone for Operations and Support', async () => {
    const t = await order();
    await acceptedEarlier(t.orderId, 50 * DAY);
    const row = async (auth: Auth) => (await mine(auth)).find((o) => o.id === t.orderId)!;
    const support = await world.staff('SUPPORT');
    expect((await list(support)).storePhoneVisible).toBe(true);
    expect((await row(support)).storePhone).toBe('+967770000222');
    const finance = await world.staff('FINANCE');
    expect((await list(finance)).storePhoneVisible).toBe(false);
    expect((await row(finance)).storePhone).toBeNull();

    await http().get('/api/v1/admin/orders/late').set(t.customer.auth).expect(403);
    await http().get('/api/v1/admin/orders/late').set(priced.shop.owner).expect(403);
    await http().get('/api/v1/admin/orders/late').expect(401);
  });

  it('shows the courier when the order is due, before and after it is late', async () => {
    const t = await order(false);
    const courier = await world.courier(ops, priced.geo.cityId, {
      online: true,
      location: { lat: CRATER.lat + 0.002, lng: CRATER.lng },
    });
    await orders.merchant(priced.shop.owner, t.orderId, 'accept').expect(200);
    const delivery = await prisma.delivery.findFirstOrThrow({ where: { orderId: t.orderId } });
    await app.get(DispatchService).startDue(delivery.id);
    const read = async (path: string) =>
      (await http().get(`/api/v1/courier/${path}`).set(courier.auth).expect(200)).body.data;
    const page = async () =>
      (await http().get(`/api/v1/orders/${t.orderId}`).set(t.customer.auth).expect(200)).body.data
        .arrival as { earliest: string; latest: string };
    const due = async (late: boolean) => {
      const { earliest, latest } = await page();
      return { earliest, latest, isLate: late };
    };

    const offer = await read('offers/current');
    expect(offer.arrival).toEqual(await due(false));
    await acceptedEarlier(t.orderId, 60 * DAY);
    expect((await read('offers/current')).arrival).toEqual(await due(true));

    await http()
      .post(`/api/v1/courier/offers/${offer.offerId as string}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', orders.key())
      .send({})
      .expect(200);
    expect((await read('deliveries/current')).arrival).toEqual(await due(true));
    const row = (await mine()).find((o) => o.id === t.orderId);
    const { courierId } = await prisma.delivery.findUniqueOrThrow({ where: { id: delivery.id } });
    const { displayName } = await prisma.user.findUniqueOrThrow({ where: { id: courierId! } });
    expect(row).toMatchObject({ deliveryStatus: 'ASSIGNED', courierName: displayName });

    await acceptedEarlier(t.orderId, -60 * DAY);
    expect((await read('deliveries/current')).arrival).toEqual(await due(false));

    await asOwner(
      `UPDATE orders SET arrival_from_minutes = NULL, arrival_to_minutes = NULL WHERE id = $1`,
      [t.orderId],
    );
    expect((await read('deliveries/current')).arrival).toBeNull();
  });
});
