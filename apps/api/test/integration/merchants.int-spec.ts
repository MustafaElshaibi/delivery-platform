import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { offerStoreTypes } from '../helpers/store-types.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { unusedPhone } from '../helpers/phones.js';
import { newRegion } from '../helpers/hierarchy.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

const PASSWORD = 'merchant long passphrase';
const rand = () => randomInt(0, 1e9);
const email = (p: string) => `${p}-${rand()}@example.test`;
type Auth = { Authorization: string };

/**
 * T-MERCHANT-001…004, T-AUTH-006 (D-022): merchants, branches, scoped memberships and
 * invitations against the real API and PostgreSQL.
 */
describe('Merchants, branches and memberships (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let ops: Auth;
  let marketA: string;
  let cityA: string;
  let cityB: string;
  const http = () => request(app.getHttpServer());

  async function opsSession(): Promise<Auth> {
    const address = email('ops');
    await prisma.user.create({
      data: {
        email: address,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Ops',
        roles: { create: [{ role: 'OPS_ADMIN' }] },
      },
    });
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: address, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set(auth)
      .send({ code: totp.generate() })
      .expect(200);
    return auth;
  }

  async function merchantLogin(address: string, expected = 200) {
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: address, password: PASSWORD, clientType: 'MERCHANT_WEB' })
      .expect(expected);
    return res.status === 200 ? secondFactor(app, address, res.body.data) : res;
  }

  async function market(code: string) {
    const res = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({ code, name: code, currencyCode: 'YER', countryCode: 'YE', cashRoundingMinor: '100' })
      .expect(201);
    await offerStoreTypes(app, ops, res.body.data.id as string);
    return res.body.data.id as string;
  }

  async function city(marketId: string) {
    const res = await http()
      .post('/api/v1/admin/geo/cities')
      .set(ops)
      .send({
        code: `mc-${rand()}`,
        nameAr: 'عدن',
        nameEn: 'Aden',
        timezone: 'Asia/Aden',
        marketId,
        regionId: await newRegion(http, ops),
        status: 'ACTIVE',
      })
      .expect(201);
    return res.body.data.id as string;
  }

  async function merchant(marketId = marketA) {
    const res = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `Merchant ${rand()}`, nameAr: 'تاجر', marketId })
      .expect(201);
    expect(res.body.data.status).toBe('PENDING_REVIEW');
    return res.body.data.id as string;
  }

  async function store(merchantId: string, cityId = cityA, kind = 'RESTAURANT') {
    const res = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(ops)
      .send({
        name: `Branch ${rand()}`,
        kind,
        cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: { lat: 12.7797, lng: 45.0367 },
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 20,
      });
    return res;
  }

  async function invite(auth: Auth, path: string, body: Record<string, unknown>, expected = 201) {
    const res = await http().post(path).set(auth).send(body).expect(expected);
    return res.body.data as { token: string; invitationId: string };
  }

  async function accept(token: string, displayName = 'Member') {
    return http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token, password: PASSWORD, displayName });
  }

  /** An ACTIVE merchant with two branches and a signed-in owner. */
  async function merchantWithOwner() {
    const merchantId = await merchant();
    const s1 = (await store(merchantId)).body.data.id as string;
    const s2 = (await store(merchantId, cityA, 'GROCERY')).body.data.id as string;
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status: 'ACTIVE', reason: 'documents checked' })
      .expect(200);
    const ownerEmail = email('owner');
    const { token } = await invite(ops, `/api/v1/admin/merchants/${merchantId}/invitations`, {
      email: ownerEmail,
      role: 'OWNER',
    });
    expect((await accept(token, 'Owner')).status).toBe(200);
    const owner = (await merchantLogin(ownerEmail)) as Auth;
    return { merchantId, s1, s2, owner, ownerEmail };
  }

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.$queryRaw`SELECT 1`;
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    ops = await opsSession();
    marketA = await market(`ma-${rand()}`);
    cityA = await city(marketA);
    cityB = await city(await market(`mb-${rand()}`));
  });

  afterAll(async () => {
    await app.close();
  });

  it('creates merchants and branches; a branch city must be in the merchant market', async () => {
    const merchantId = await merchant();
    const created = await store(merchantId);
    expect(created.status).toBe(201);
    expect(created.body.data).toMatchObject({
      status: 'PAUSED',
      inventoryMode: 'AVAILABILITY_ONLY', // D-010 default for restaurants
      timezone: 'Asia/Aden',
      currency: { code: 'YER', exponent: 2 }, // the merchant market's currency (ISO 4217 data)
      openNow: { open: false, reason: 'MERCHANT_NOT_ACTIVE' },
    });
    expect((await store(merchantId, cityA, 'GROCERY')).body.data.inventoryMode).toBe('TRACKED');

    const outside = await store(merchantId, cityB);
    expect(outside.status).toBe(422);
    expect(outside.body.error.code).toBe('STORE_CITY_OUTSIDE_MARKET');
    await expect(
      prisma.$executeRaw`UPDATE stores SET city_id = ${cityB}::uuid WHERE id = ${created.body.data.id as string}::uuid`,
    ).rejects.toThrow(/differs from merchant market/);

    // Onboarding transitions.
    const bad = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status: 'SUSPENDED', reason: 'not yet active' })
      .expect(409);
    expect(bad.body.error.code).toBe('MERCHANT_STATE_CONFLICT');
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status: 'ACTIVE', reason: 'approved' })
      .expect(200);
    const detail = await http().get(`/api/v1/admin/merchants/${merchantId}`).set(ops).expect(200);
    expect(detail.body.data).toMatchObject({ status: 'ACTIVE', storeCount: 2 });
    const audit = await prisma.auditLog.count({
      where: { resourceType: 'merchant', resourceId: merchantId },
    });
    expect(audit).toBeGreaterThanOrEqual(2);
  });

  it('an invited owner creates an account and signs in to merchant web; tokens are single use', async () => {
    const { merchantId, owner, ownerEmail } = await merchantWithOwner();
    const memberships = await http().get('/api/v1/merchant/memberships').set(owner).expect(200);
    expect(memberships.body.data).toHaveLength(1);
    expect(memberships.body.data[0]).toMatchObject({
      merchantId,
      role: 'OWNER',
      allBranches: true,
    });
    expect(memberships.body.data[0].stores).toHaveLength(2);
    expect(memberships.body.data[0].capabilities).toContain('members.manage');

    // The email is not marked verified: the link went to the inviter, not the mailbox.
    const user = await prisma.user.findUniqueOrThrow({ where: { email: ownerEmail } });
    expect(user.emailVerifiedAt).toBeNull();

    // A customer (no membership) cannot open a merchant-web session.
    const phone = await unusedPhone(prisma);
    await http()
      .post('/api/v1/auth/register')
      .send({ phone, password: PASSWORD, displayName: 'C' })
      .expect(201);
    const refused = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: phone, password: PASSWORD, clientType: 'MERCHANT_WEB' });
    expect(refused.status).toBeGreaterThanOrEqual(400);

    // Concurrent accepts of one token: exactly one wins.
    const { token } = await invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: email('staff'),
      role: 'STAFF',
      allBranches: true,
    });
    const results = await Promise.all(Array.from({ length: 5 }, () => accept(token)));
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(r.body.error.code).toBe('INVITATION_NOT_VALID');
    }
    // Re-inviting replaces the previous pending invitation.
    const again = email('again');
    const first = await invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: again,
      role: 'STAFF',
      allBranches: true,
    });
    await invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: again,
      role: 'MANAGER',
      allBranches: true,
    });
    expect((await accept(first.token)).body.error.code).toBe('INVITATION_NOT_VALID');
  });

  it('branch scope and merchant isolation: outside scope is 404, missing capability is 403', async () => {
    const { merchantId, s1, s2, owner } = await merchantWithOwner();
    const other = await merchantWithOwner();
    const staffEmail = email('staff');
    const { token } = await invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: staffEmail,
      role: 'STAFF',
      storeIds: [s1],
    });
    expect((await accept(token, 'Staff')).status).toBe(200);
    const staff = (await merchantLogin(staffEmail)) as Auth;

    await http().get(`/api/v1/merchant/stores/${s1}`).set(staff).expect(200);
    expect(
      (await http().get(`/api/v1/merchant/stores/${s2}`).set(staff).expect(404)).body.error.code,
    ).toBe('STORE_NOT_FOUND');
    await http().get(`/api/v1/merchant/stores/${other.s1}`).set(staff).expect(404);
    await http().get(`/api/v1/merchant/stores/${other.s1}`).set(owner).expect(404);
    await http()
      .get(`/api/v1/merchant/merchants/${other.merchantId}/members`)
      .set(owner)
      .expect(404);

    // Staff can use busy mode but not edit hours, settings or members.
    await http()
      .put(`/api/v1/merchant/stores/${s1}/busy`)
      .set(staff)
      .send({ minutes: 15 })
      .expect(200);
    const forbidden = await http()
      .put(`/api/v1/merchant/stores/${s1}/hours`)
      .set(staff)
      .send({ intervals: [] })
      .expect(403);
    expect(forbidden.body.error.code).toBe('FORBIDDEN');
    await http().get(`/api/v1/merchant/merchants/${merchantId}/members`).set(staff).expect(403);
    // Staff cannot invite; an owner cannot invite an owner.
    await invite(
      staff,
      `/api/v1/merchant/merchants/${merchantId}/invitations`,
      { email: email('x'), role: 'STAFF', allBranches: true },
      403,
    );
    await invite(
      owner,
      `/api/v1/merchant/merchants/${merchantId}/invitations`,
      { email: email('x'), role: 'OWNER' },
      403,
    );

    // Owner edits settings; money stays a decimal string.
    const updated = await http()
      .patch(`/api/v1/merchant/stores/${s1}`)
      .set(owner)
      .send({ prepTimeMinutes: 25, minimumOrderMinor: '150000' })
      .expect(200);
    expect(updated.body.data).toMatchObject({ prepTimeMinutes: 25, minimumOrderMinor: '150000' });
    // Admin-only settings are not part of the merchant API.
    await http()
      .patch(`/api/v1/merchant/stores/${s1}`)
      .set(owner)
      .send({ deliveryMode: 'STORE_ONLY' })
      .expect(400);
  });

  it('hours, closures and busy mode decide whether a branch is open now', async () => {
    const { s1, owner } = await merchantWithOwner();
    const allWeek = Array.from({ length: 7 }, (_, d) => ({
      dayOfWeek: d,
      opens: '00:00',
      closes: '24:00',
    }));
    await http()
      .put(`/api/v1/merchant/stores/${s1}/hours`)
      .set(owner)
      .send({ intervals: allWeek })
      .expect(200);
    // A branch opens only once Operations set its delivery coverage (T-GEO-008).
    await http()
      .put(`/api/v1/admin/stores/${s1}/coverage`)
      .set(ops)
      .send({ mode: 'CITY_WIDE', reason: 'test branch serves its city' })
      .expect(200);
    await http()
      .post(`/api/v1/merchant/stores/${s1}/status`)
      .set(owner)
      .send({ status: 'ACTIVE' })
      .expect(200);
    let view = await http().get(`/api/v1/merchant/stores/${s1}`).set(owner).expect(200);
    expect(view.body.data.openNow).toEqual({ open: true, reason: 'OPEN' });
    expect(view.body.data.hours).toHaveLength(7);

    const overlap = await http()
      .put(`/api/v1/merchant/stores/${s1}/hours`)
      .set(owner)
      .send({
        intervals: [
          { dayOfWeek: 1, opens: '10:00', closes: '14:00' },
          { dayOfWeek: 1, opens: '13:00', closes: '18:00' },
        ],
      })
      .expect(400);
    expect(overlap.body.error.code).toBe('INVALID_HOURS');

    const now = Date.now();
    const closure = await http()
      .post(`/api/v1/merchant/stores/${s1}/closures`)
      .set(owner)
      .send({
        startsAt: new Date(now - 60_000).toISOString(),
        endsAt: new Date(now + 3_600_000).toISOString(),
        reason: 'Maintenance',
      })
      .expect(201);
    expect(closure.body.data.openNow.reason).toBe('TEMPORARILY_CLOSED');
    view = await http()
      .delete(
        `/api/v1/merchant/stores/${s1}/closures/${closure.body.data.closures[0].id as string}`,
      )
      .set(owner)
      .expect(200);
    expect(view.body.data.openNow.open).toBe(true);

    view = await http()
      .put(`/api/v1/merchant/stores/${s1}/busy`)
      .set(owner)
      .send({ minutes: 30 })
      .expect(200);
    expect(view.body.data.openNow.reason).toBe('BUSY');
    view = await http()
      .put(`/api/v1/merchant/stores/${s1}/busy`)
      .set(owner)
      .send({ minutes: null })
      .expect(200);
    expect(view.body.data.openNow.open).toBe(true);

    // A platform suspension wins and the merchant cannot lift it.
    await http()
      .post(`/api/v1/admin/stores/${s1}/suspension`)
      .set(ops)
      .send({ suspended: true, reason: 'complaints' })
      .expect(200);
    const blocked = await http()
      .post(`/api/v1/merchant/stores/${s1}/status`)
      .set(owner)
      .send({ status: 'ACTIVE' })
      .expect(409);
    expect(blocked.body.error.code).toBe('STORE_STATE_CONFLICT');
    const lifted = await http()
      .post(`/api/v1/admin/stores/${s1}/suspension`)
      .set(ops)
      .send({ suspended: false, reason: 'resolved' })
      .expect(200);
    expect(lifted.body.data.status).toBe('PAUSED');
  });

  it('keeps an owner; removing the last membership ends merchant-web access', async () => {
    const { merchantId, owner } = await merchantWithOwner();
    const members = await http()
      .get(`/api/v1/merchant/merchants/${merchantId}/members`)
      .set(owner)
      .expect(200);
    const ownerMember = members.body.data[0] as { id: string };
    const last = await http()
      .delete(`/api/v1/merchant/merchants/${merchantId}/members/${ownerMember.id}`)
      .set(owner)
      .expect(422);
    expect(last.body.error.code).toBe('LAST_OWNER');

    const managerEmail = email('manager');
    const { token } = await invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: managerEmail,
      role: 'MANAGER',
      allBranches: true,
    });
    await accept(token, 'Manager');
    const manager = (await merchantLogin(managerEmail)) as Auth;
    await http().get('/api/v1/merchant/memberships').set(manager).expect(200);

    const list = await http()
      .get(`/api/v1/merchant/merchants/${merchantId}/members`)
      .set(owner)
      .expect(200);
    const managerMember = (list.body.data as { id: string; email: string }[]).find(
      (m) => m.email === managerEmail,
    )!;
    await http()
      .delete(`/api/v1/merchant/merchants/${merchantId}/members/${managerMember.id}`)
      .set(owner)
      .expect(200);

    // The live session ends immediately and a new merchant-web sign-in is refused.
    await http().get('/api/v1/merchant/memberships').set(manager).expect(401);
    const again = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: managerEmail, password: PASSWORD, clientType: 'MERCHANT_WEB' });
    expect(again.status).toBeGreaterThanOrEqual(400);
    const user = await prisma.user.findUniqueOrThrow({
      where: { email: managerEmail },
      include: { roles: true },
    });
    expect(user.roles.map((r) => r.role)).not.toContain('MERCHANT');
  });

  it('the MERCHANT role cannot be granted or revoked by hand', async () => {
    const phone = await unusedPhone(prisma);
    const reg = await http()
      .post('/api/v1/auth/register')
      .send({ phone, password: PASSWORD, displayName: 'C' })
      .expect(201);
    const userId = reg.body.data.userId as string;
    await http()
      .post(`/api/v1/admin/users/${userId}/roles`)
      .set(ops)
      .send({ role: 'MERCHANT' })
      .expect(400);
    await http().delete(`/api/v1/admin/users/${userId}/roles/MERCHANT`).set(ops).expect(400);
  });
});
