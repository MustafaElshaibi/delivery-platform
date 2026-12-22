import type { INestApplication } from '@nestjs/common';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, CRATER, marketplace, PASSWORD } from '../helpers/marketplace.js';

/** T-DELIVERY-001/002 (D-022, D-008): courier onboarding, availability and location intake. */
describe('Couriers (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let geo: { marketId: string; cityId: string; areaId: string };
  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    geo = await world.geography(ops);
  });

  afterAll(async () => {
    await app.close();
  });

  const loginCourierApp = (phone: string) =>
    http()
      .post('/api/v1/auth/login')
      .send({ identifier: phone, password: PASSWORD, clientType: 'COURIER_APP' });

  it('lists the cities an application can name, to signed-in accounts only', async () => {
    await http().get('/api/v1/me/courier-application/cities').expect(401);
    const applicant = await world.customer();
    const res = await http()
      .get('/api/v1/me/courier-application/cities')
      .set(applicant.auth)
      .expect(200);
    const cities = res.body.data as Record<string, unknown>[];
    expect(cities.find((c) => c['id'] === geo.cityId)).toBeDefined();
    for (const city of cities) expect(Object.keys(city).sort()).toEqual(['id', 'nameAr', 'nameEn']);

    // A city that is switched off is not offered (an application for it would be refused).
    await http()
      .patch(`/api/v1/admin/geo/cities/${geo.cityId}`)
      .set(ops)
      .send({ status: 'INACTIVE' })
      .expect(200);
    const without = await http()
      .get('/api/v1/me/courier-application/cities')
      .set(applicant.auth)
      .expect(200);
    expect((without.body.data as { id: string }[]).map((c) => c.id)).not.toContain(geo.cityId);
    await http()
      .patch(`/api/v1/admin/geo/cities/${geo.cityId}`)
      .set(ops)
      .send({ status: 'ACTIVE' })
      .expect(200);
  });

  it('applies with a verified phone; Operations approves; the courier app opens', async () => {
    const unverified = await world.customer({ verified: false });
    const refused = await http()
      .post('/api/v1/me/courier-application')
      .set(unverified.auth)
      .send({ cityId: geo.cityId, vehicleType: 'CAR' });
    expect([refused.status, refused.body.error.code]).toEqual([403, 'PHONE_NOT_VERIFIED']);

    const applicant = await world.customer();
    const applied = await http()
      .post('/api/v1/me/courier-application')
      .set(applicant.auth)
      .send({ cityId: geo.cityId, vehicleType: 'MOTORCYCLE' })
      .expect(201);
    expect(applied.body.data).toMatchObject({ status: 'APPLIED', availability: 'OFFLINE' });
    const twice = await http()
      .post('/api/v1/me/courier-application')
      .set(applicant.auth)
      .send({ cityId: geo.cityId, vehicleType: 'MOTORCYCLE' });
    expect(twice.body.error.code).toBe('COURIER_APPLICATION_EXISTS');

    expect((await loginCourierApp(applicant.phone)).body.error.code).toBe('CLIENT_NOT_ALLOWED');
    const pending = await http().get('/api/v1/admin/couriers?status=APPLIED').set(ops).expect(200);
    expect(pending.body.data.some((c: { userId: string }) => c.userId === applicant.userId)).toBe(
      true,
    );

    await http()
      .post(`/api/v1/admin/couriers/${applicant.userId}/approve`)
      .set(ops)
      .send({ reason: 'Documents verified' })
      .expect(200);
    const login = await loginCourierApp(applicant.phone).expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const me = await http().get('/api/v1/courier/me').set(auth).expect(200);
    expect(me.body.data).toMatchObject({ status: 'APPROVED', cityId: geo.cityId });

    const again = await http()
      .post(`/api/v1/admin/couriers/${applicant.userId}/approve`)
      .set(ops)
      .send({ reason: 'Again' });
    expect([again.status, again.body.error.code]).toEqual([409, 'COURIER_STATE_CONFLICT']);
    // Customers and couriers cannot manage couriers.
    await http().get('/api/v1/admin/couriers').set(auth).expect(403);

    // DC-002: sessions are scoped to their application. The same account's customer-app session
    // does no courier work, and its courier-app session does no customer ordering.
    await http().get('/api/v1/courier/me').set(applicant.auth).expect(403);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(applicant.auth)
      .send({ available: true })
      .expect(403);
    await http().get('/api/v1/cart').set(auth).expect(403);
    const scoped = await http().get('/api/v1/me').set(auth).expect(200);
    expect(scoped.body.data.permissions).toEqual(['courier.work', 'support.own']);
    const asCustomer = await http().get('/api/v1/me').set(applicant.auth).expect(200);
    expect(asCustomer.body.data.permissions).toEqual([
      'addresses.own',
      'orders.own',
      'support.own',
    ]);
    expect(asCustomer.body.data.roles).toEqual(expect.arrayContaining(['CUSTOMER', 'COURIER']));
  });

  it('suspension ends courier-app access immediately; reinstating restores it', async () => {
    const c = await world.courier(ops, geo.cityId, { online: true });
    await http()
      .post(`/api/v1/admin/couriers/${c.userId}/suspend`)
      .set(ops)
      .send({ reason: 'Complaint under review' })
      .expect(200);
    await http().get('/api/v1/courier/me').set(c.auth).expect(401); // session revoked
    expect((await loginCourierApp(c.phone)).body.error.code).toBe('CLIENT_NOT_ALLOWED');
    const view = await http().get(`/api/v1/admin/couriers/${c.userId}`).set(ops).expect(200);
    expect(view.body.data).toMatchObject({ status: 'SUSPENDED', availability: 'OFFLINE' });
    await http()
      .post(`/api/v1/admin/couriers/${c.userId}/reinstate`)
      .set(ops)
      .send({ reason: 'Review closed' })
      .expect(200);
    await loginCourierApp(c.phone).expect(200);
    expect(
      (
        await http()
          .post(`/api/v1/admin/couriers/${c.userId}/approve`)
          .set(ops)
          .send({ reason: 'x' })
      ).status,
    ).toBe(400);
  });

  it('only approved couriers go online; the database refuses otherwise', async () => {
    const c = await world.courier(ops, geo.cityId);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(c.auth)
      .send({ available: true })
      .expect(200);
    await expect(
      world.prisma
        .$executeRaw`UPDATE courier_profiles SET status = 'SUSPENDED' WHERE user_id = ${c.userId}::uuid`,
    ).rejects.toThrow(/courier_profiles_available_check/);
    await http()
      .put('/api/v1/courier/me/availability')
      .set(c.auth)
      .send({ available: false })
      .expect(200);
  });

  it('takes locations only while online; flags stale and impossible points', async () => {
    const c = await world.courier(ops, geo.cityId);
    const send = (body: Record<string, unknown>) =>
      http().post('/api/v1/courier/me/location').set(c.auth).send(body);
    const now = Date.now();
    const offline = await send({ ...CRATER, recordedAt: new Date(now).toISOString() });
    expect([offline.status, offline.body.error.code]).toEqual([409, 'COURIER_NOT_ON_DUTY']);

    await http()
      .put('/api/v1/courier/me/availability')
      .set(c.auth)
      .send({ available: true })
      .expect(200);
    const first = await send({
      ...CRATER,
      recordedAt: new Date(now - 30_000).toISOString(),
    }).expect(200);
    expect(first.body.data).toEqual({ accepted: true, flag: null });
    const jump = await send({
      lat: CRATER.lat + 0.1,
      lng: CRATER.lng,
      recordedAt: new Date(now - 5_000).toISOString(),
    }).expect(200);
    expect(jump.body.data).toEqual({ accepted: false, flag: 'IMPLAUSIBLE_SPEED' });
    const stale = await send({
      ...CRATER,
      recordedAt: new Date(now - 10 * 60_000).toISOString(),
    }).expect(200);
    expect(stale.body.data.flag).toBe('STALE');
    const future = await send({ ...CRATER, recordedAt: new Date(now + 10 * 60_000).toISOString() });
    expect(future.body.error.code).toBe('INVALID_LOCATION_TIME');

    const me = await http().get('/api/v1/courier/me').set(c.auth).expect(200);
    expect(me.body.data.location).toMatchObject(CRATER); // flagged points never moved it
    const pings = await world.prisma.courierLocationPing.findMany({
      where: { courierId: c.userId },
    });
    expect(pings.map((p) => p.flag).sort()).toEqual(['IMPLAUSIBLE_SPEED', 'STALE', null].sort());
    expect((await send({ lat: 95, lng: 45, recordedAt: new Date().toISOString() })).status).toBe(
      400,
    );
  });

  it('limits location reports per courier without storing excess points', async () => {
    const firstCourier = await world.courier(ops, geo.cityId, { online: true });
    const secondCourier = await world.courier(ops, geo.cityId, { online: true });
    const report = (auth: Auth, lat: number) =>
      http()
        .post('/api/v1/courier/me/location')
        .set(auth)
        .send({ lat, lng: CRATER.lng, recordedAt: new Date().toISOString() });

    for (let i = 0; i < 6; i += 1) {
      await report(firstCourier.auth, CRATER.lat).expect(200);
    }
    const before = await world.prisma.courierLocationPing.count({
      where: { courierId: firstCourier.userId },
    });
    expect(before).toBe(6);
    const latestBefore = await world.prisma.courierLocation.findUnique({
      where: { courierId: firstCourier.userId },
    });
    const excess = await report(firstCourier.auth, CRATER.lat + 0.01).expect(429);
    expect(excess.body.error.code).toBe('RATE_LIMITED');
    expect(Number(excess.headers['retry-after'])).toBeGreaterThan(0);
    expect(
      await world.prisma.courierLocationPing.count({
        where: { courierId: firstCourier.userId },
      }),
    ).toBe(before);
    expect(
      await world.prisma.courierLocation.findUnique({
        where: { courierId: firstCourier.userId },
      }),
    ).toEqual(latestBefore);
    await report(secondCourier.auth, CRATER.lat).expect(200);
    expect(
      await world.prisma.courierLocationPing.count({
        where: { courierId: secondCourier.userId },
      }),
    ).toBe(1);
  });
});
