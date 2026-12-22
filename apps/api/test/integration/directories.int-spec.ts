import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { DispatchService } from '../../src/modules/delivery/application/dispatch.service.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { unusedPhone } from '../helpers/phones.js';
import { type Auth, CRATER, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

interface Row {
  courierId?: string;
  userId?: string;
  [field: string]: unknown;
}

/** T-WEB-006: the staff directories of couriers and customers. */
describe('Admin directories (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let dispatch: DispatchService;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  let support: Auth;
  let finance: Auth;
  const http = () => world.http();
  const key = () => `k-${randomUUID()}`;
  const near = { lat: CRATER.lat + 0.002, lng: CRATER.lng };
  /** Unique per run, so earlier rows in the shared test database never match. */
  const token = () => `Dir${randomUUID().slice(0, 8)}`;

  const list = async (kind: 'couriers' | 'customers', query: Record<string, string>) =>
    (await http().get(`/api/v1/admin/directory/${kind}`).query(query).set(support).expect(200)).body
      .data as { items: Row[]; nextCursor: string | null };
  const couriers = async (query: Record<string, string>) =>
    (await list('couriers', query)).items.map((r) => r.courierId);
  const customers = async (query: Record<string, string>) =>
    (await list('customers', query)).items.map((r) => r.userId);

  const rename = (id: string, displayName: string) =>
    prisma.user.update({ where: { id }, data: { displayName } });

  const act = (auth: Auth, deliveryId: string, action: string, body: object = {}) =>
    http()
      .post(`/api/v1/courier/deliveries/${deliveryId}/${action}`)
      .set(auth)
      .set('Idempotency-Key', key())
      .send(body);

  /** Own market; an order picked up and on its way with an online courier. */
  async function enRoute(customer?: Awaited<ReturnType<typeof world.customer>>) {
    const priced = await orders.pricedShop(ops);
    const courier = await world.courier(ops, priced.geo.cityId, { online: true, location: near });
    const placed = await orders.placeOrder(priced.shop, priced.productId, { customer });
    await orders.merchant(priced.shop.owner, placed.orderId, 'accept').expect(200);
    const d = await prisma.delivery.findFirstOrThrow({ where: { orderId: placed.orderId } });
    await dispatch.startDue(d.id);
    const offer = await prisma.deliveryOffer.findFirstOrThrow({
      where: { deliveryId: d.id, status: 'PENDING' },
    });
    await http()
      .post(`/api/v1/courier/offers/${offer.id}/accept`)
      .set(courier.auth)
      .set('Idempotency-Key', key())
      .send({})
      .expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'start-preparing').expect(200);
    await orders.merchant(priced.shop.owner, placed.orderId, 'ready').expect(200);
    for (const step of ['arrived', 'picked-up', 'departed']) {
      await act(courier.auth, d.id, step).expect(200);
    }
    return { ...priced, ...placed, courier, deliveryId: d.id };
  }

  async function failOnCustomer(t: Awaited<ReturnType<typeof enRoute>>) {
    await act(t.courier.auth, t.deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' }).expect(200);
    const incident = await prisma.deliveryIncident.findUniqueOrThrow({
      where: { deliveryId: t.deliveryId },
    });
    await http()
      .post(`/api/v1/admin/delivery-incidents/${incident.id}/resolve`)
      .set(support)
      .send({ resolution: 'DISPOSED', responsibleParty: 'CUSTOMER', note: 'Refused at the door' })
      .expect(200);
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    dispatch = app.get(DispatchService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
    support = await world.staff('SUPPORT');
    finance = await world.staff('FINANCE');
  });

  afterAll(async () => {
    await app.close();
  });

  it('couriers: search and filters, masked phones, and an audited profile', async () => {
    const t = await enRoute();
    const idle = await world.courier(ops, t.geo.cityId, { online: false });
    const name = token();
    await rename(t.courier.userId, `${name} Busy`);
    await rename(idle.userId, `${name} Idle`);
    const both = [idle.userId, t.courier.userId];
    const scope = { cityId: t.geo.cityId };

    // Newest account first.
    expect(await couriers(scope)).toEqual(both);
    expect(await couriers({ marketId: t.geo.marketId })).toEqual(both);
    expect(await couriers({ q: name.toLowerCase() })).toEqual(both);
    expect(await couriers({ q: `${name} Idle` })).toEqual([idle.userId]);
    expect(await couriers({ ...scope, q: idle.phone.slice(-7) })).toEqual([idle.userId]);
    expect(await couriers({ ...scope, status: 'APPROVED' })).toEqual(both);
    expect(await couriers({ ...scope, status: 'APPLIED' })).toEqual([]);
    expect(await couriers({ ...scope, online: 'true' })).toEqual([t.courier.userId]);
    expect(await couriers({ ...scope, online: 'false' })).toEqual([idle.userId]);
    // Wildcards are ordinary characters.
    expect(await couriers({ q: '%%' })).toEqual([]);

    await http()
      .post(`/api/v1/admin/users/${idle.userId}/suspend`)
      .set(ops)
      .send({ reason: 'Directory test' })
      .expect(200);
    expect(await couriers({ ...scope, suspended: 'true' })).toEqual([idle.userId]);
    expect(await couriers({ ...scope, suspended: 'false' })).toEqual([t.courier.userId]);
    expect(await couriers({ q: name, suspended: 'true' })).toEqual([idle.userId]);

    // Over the limit: the same exposure that assignment uses, against a limit lowered afterwards.
    expect(await couriers({ ...scope, cashOverLimit: 'true' })).toEqual([]);
    await orders.setPolicy(finance, 'courier.cash_limit', 'COURIER', t.courier.userId, {
      limit: { amountMinor: '1', currency: 'YER' },
    });
    expect(await couriers({ ...scope, cashOverLimit: 'true' })).toEqual([t.courier.userId]);
    expect(await couriers({ ...scope, cashOverLimit: 'false' })).toEqual([idle.userId]);

    const page = await list('couriers', scope);
    const raw = JSON.stringify(page);
    expect(raw).not.toContain(idle.phone);
    expect(raw).not.toContain(t.courier.phone);
    expect(page.items[0]!.phoneMasked).toBe(
      `${'*'.repeat(idle.phone.length - 4)}${idle.phone.slice(-4)}`,
    );

    const profile = await http()
      .get(`/api/v1/admin/directory/couriers/${t.courier.userId}`)
      .set(support)
      .expect(200);
    expect(profile.body.data).toMatchObject({
      phone: t.courier.phone,
      online: true,
      currentDelivery: { deliveryId: t.deliveryId, orderId: t.orderId },
      recentDeliveries: [{ deliveryId: t.deliveryId }],
      incidents: [],
    });
    expect(
      await prisma.auditLog.count({
        where: { action: 'courier.profile_viewed', resourceId: t.courier.userId },
      }),
    ).toBe(1);

    await failOnCustomer(t);
    const after = await http()
      .get(`/api/v1/admin/directory/couriers/${t.courier.userId}`)
      .set(ops)
      .expect(200);
    expect(after.body.data.currentDelivery).toBeNull();
    expect(after.body.data.incidents).toMatchObject([
      { orderId: t.orderId, cause: 'CUSTOMER_REFUSED', status: 'RESOLVED' },
    ]);
  }, 60_000);

  it('couriers: Operations and Support only; bad input is refused', async () => {
    const path = '/api/v1/admin/directory/couriers';
    await http().get(path).expect(401);
    await http().get(path).set(finance).expect(403);
    await http().get(`${path}/${randomUUID()}`).set(finance).expect(403);
    await http().get(`${path}/options`).set(finance).expect(403);
    await http()
      .get(path)
      .set((await world.customer()).auth)
      .expect(403);
    await http().get(`${path}/${randomUUID()}`).set(support).expect(404);
    const short = await http().get(path).query({ q: '12' }).set(support).expect(400);
    expect(short.body.error.code).toBe('INVALID_SEARCH');
    await http().get(path).query({ status: 'NOPE' }).set(support).expect(400);
    await http().get(path).query({ extra: '1' }).set(support).expect(400);
    await http().get(path).query({ cursor: 'abc' }).set(support).expect(400);
  });

  it('customers: search and filters, no address or full contact in the list', async () => {
    const geo = await orders.pricedShop(ops);
    const name = token();
    const local = name.toLowerCase();
    const plain = await world.customer();
    const unverified = await world.customer({ verified: false });
    await rename(plain.userId, `${name} Plain`);
    await rename(unverified.userId, `${name} Unverified`);
    await prisma.user.update({
      where: { id: plain.userId },
      data: { email: `${local}@example.test` },
    });
    const secret = `Secret lane ${name}`;
    await http()
      .post('/api/v1/me/addresses')
      .set(plain.auth)
      .send({
        label: 'Home',
        region: 'Aden',
        city: 'Aden',
        district: 'Crater',
        details: secret,
        location: CRATER,
        marketId: geo.geo.marketId,
      })
      .expect(201);

    expect(await customers({ q: name })).toEqual([unverified.userId, plain.userId]);
    expect(await customers({ q: `${local}@EXAMPLE` })).toEqual([plain.userId]);
    expect(await customers({ q: unverified.phone.slice(-7) })).toContain(unverified.userId);
    expect(await customers({ q: name, phoneVerified: 'true' })).toEqual([plain.userId]);
    expect(await customers({ q: name, phoneVerified: 'false' })).toEqual([unverified.userId]);
    expect(await customers({ q: name, marketId: geo.geo.marketId })).toEqual([plain.userId]);
    expect(await customers({ q: name, cashBlocked: 'false' })).toHaveLength(2);
    expect(await customers({ q: name, cashBlocked: 'true' })).toEqual([]);
    await http()
      .post(`/api/v1/admin/users/${unverified.userId}/suspend`)
      .set(ops)
      .send({ reason: 'Directory test' })
      .expect(200);
    expect(await customers({ q: name, suspended: 'true' })).toEqual([unverified.userId]);
    expect(await customers({ q: name, suspended: 'false' })).toEqual([plain.userId]);

    const raw = JSON.stringify(await list('customers', { q: name }));
    expect(raw).not.toContain(plain.phone);
    expect(raw).not.toContain(`${local}@example.test`);
    expect(raw).not.toContain(secret);
    expect(raw).toContain('d***@example.test');

    const profile = await http()
      .get(`/api/v1/admin/directory/customers/${plain.userId}`)
      .set(finance)
      .expect(200);
    expect(profile.body.data.addresses).toMatchObject([{ label: 'Home', isDefault: true }]);
    expect(profile.body.data.addresses[0].line).toContain(secret);
    expect(
      await prisma.auditLog.count({
        where: { action: 'customer.profile_viewed', resourceId: plain.userId },
      }),
    ).toBe(1);

    const path = '/api/v1/admin/directory/customers';
    await http().get(path).expect(401);
    await http().get(path).set(plain.auth).expect(403);
    await http().get(`${path}/${plain.userId}`).set(plain.auth).expect(403);
    await http().get(`${path}/${randomUUID()}`).set(support).expect(404);
  }, 60_000);

  it('customers: the no-show block filter follows the review, and lifts are listed', async () => {
    const first = await enRoute();
    const { customer } = first;
    const name = token();
    await rename(customer.userId, name);
    await failOnCustomer(first);
    expect(await customers({ q: name, cashBlocked: 'true' })).toEqual([]);
    await failOnCustomer(await enRoute(customer));

    expect(await customers({ q: name, cashBlocked: 'true' })).toEqual([customer.userId]);
    expect(await customers({ q: name, cashBlocked: 'false' })).toEqual([]);
    expect((await list('customers', { q: name })).items[0]).toMatchObject({ cashBlocked: true });
    // The market filter also counts orders.
    expect(await customers({ cashBlocked: 'true', marketId: first.geo.marketId })).toEqual([
      customer.userId,
    ]);

    await http()
      .post(`/api/v1/admin/customers/${customer.userId}/cash-block/lift`)
      .set(ops)
      .send({ reason: 'Spoke with the customer' })
      .expect(200);
    expect(await customers({ q: name, cashBlocked: 'true' })).toEqual([]);
    const profile = await http()
      .get(`/api/v1/admin/directory/customers/${customer.userId}`)
      .set(support)
      .expect(200);
    expect(profile.body.data.cashBlockLifts).toMatchObject([
      { reason: 'Spoke with the customer', liftedByName: 'OPS_ADMIN' },
    ]);
    expect(profile.body.data.recentOrders).toHaveLength(2);
  }, 90_000);

  it('pages are stable: every row once, in order, while new accounts appear', async () => {
    const geo = await world.geography(ops);
    const name = token();
    const seed = async () => {
      const user = await prisma.user.create({
        data: {
          phone: await unusedPhone(prisma),
          passwordHash: 'not-a-hash',
          displayName: name,
          roles: { create: { role: 'CUSTOMER' } },
          courierProfile: {
            create: { cityId: geo.cityId, marketId: geo.marketId, vehicleType: 'CAR' },
          },
        },
      });
      return user.id;
    };
    const seeded: string[] = [];
    for (let i = 0; i < 30; i += 1) seeded.push(await seed());
    const newestFirst = [...seeded].sort().reverse();

    for (const [kind, query] of [
      ['couriers', { cityId: geo.cityId }],
      ['couriers', { q: name }],
      ['customers', { q: name }],
    ] as const) {
      const first = await list(kind, query);
      expect(first.items).toHaveLength(25);
      expect(first.nextCursor).toBeTruthy();
      const late = await seed();
      const second = await list(kind, { ...query, cursor: first.nextCursor! });
      expect(second.nextCursor).toBeNull();
      const ids = [...first.items, ...second.items].map((r) => r.courierId ?? r.userId);
      expect(ids.filter((id) => seeded.includes(id as string))).toEqual(newestFirst);
      expect(ids).not.toContain(late);
      expect(new Set(ids).size).toBe(ids.length);
      await prisma.courierProfile.delete({ where: { userId: late } });
      await prisma.userRoleGrant.deleteMany({ where: { userId: late } });
      await prisma.user.delete({ where: { id: late } });
    }
  }, 60_000);
});
