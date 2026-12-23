import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import * as OTPAuth from 'otpauth';
import { io } from 'socket.io-client';
import { MembershipAccess } from '../../src/modules/merchants/merchants.public.js';
import { plan } from '../../src/modules/notifications/domain/notification-policy.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { REALTIME_PATH } from '../../src/platform/realtime/redis-io.adapter.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD, rand } from '../helpers/marketplace.js';
import { secondFactor } from '../helpers/merchant-mfa.js';
import { unusedPhone } from '../helpers/phones.js';
import { liveRoutes } from '../helpers/route-inventory.js';

/**
 * T-AUTH-022 (D-061a, D-061b, D-061c) against the real API, PostgreSQL and Redis: merchant
 * owners need a second factor wherever owner rights are used, sign-in settings need a fresh
 * proof, and a lost factor is reset by a super administrator only.
 */
describe('Second factor for merchant owners (T-AUTH-022)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let url: string;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let superAdmin: Auth;
  let geo: { marketId: string; cityId: string };
  let shop: { merchantId: string; storeId: string; owner: Auth };

  const http = () => world.http();
  const post = (auth: Auth, path: string, body: object = {}) =>
    http().post(`/api/v1${path}`).set(auth).send(body);
  const get = (auth: Auth, path: string) => http().get(`/api/v1${path}`).set(auth);
  const bearer = (token: string): Auth => ({ Authorization: `Bearer ${token}` });

  async function signIn(identifier: string, clientType: string) {
    const res = await http()
      .post('/api/v1/auth/login')
      .send({ identifier, password: PASSWORD, clientType })
      .expect(200);
    const data = res.body.data as { accessToken: string; mfa: string; sessionId: string };
    return { auth: bearer(data.accessToken), ...data };
  }

  /** Enrols through the API; returns the secret and the recovery codes. */
  async function enrol(auth: Auth) {
    const started = await post(auth, '/me/mfa/totp/enroll').expect(200);
    const secret = OTPAuth.Secret.fromBase32(started.body.data.secret as string);
    const done = await post(auth, '/me/mfa/totp/activate', {
      code: new OTPAuth.TOTP({ secret }).generate(),
    }).expect(200);
    return { secret, recoveryCodes: done.body.data.recoveryCodes as string[] };
  }

  /** A new member by invitation, with a phone and the customer role: one person, two apps. */
  async function member(merchantId: string, role: 'OWNER' | 'MANAGER' | 'STAFF') {
    const email = `${role.toLowerCase()}-${rand()}@example.test`;
    const invitation = await post(ops, `/admin/merchants/${merchantId}/invitations`, {
      email,
      role,
      allBranches: true,
    }).expect(201);
    await http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token: invitation.body.data.token, password: PASSWORD, displayName: role })
      .expect(200);
    const phone = await unusedPhone(prisma);
    const user = await prisma.user.update({
      where: { email },
      data: {
        phone,
        phoneVerifiedAt: new Date(),
        emailVerifiedAt: new Date(),
        roles: { create: [{ role: 'CUSTOMER' }] },
      },
    });
    return { email, phone, userId: user.id };
  }

  async function newMerchant() {
    const m = await post(ops, '/admin/merchants', {
      name: `Second ${rand()}`,
      marketId: geo.marketId,
    }).expect(201);
    const id = m.body.data.id as string;
    await post(ops, `/admin/merchants/${id}/status`, {
      status: 'ACTIVE',
      reason: 'approved for tests',
    }).expect(200);
    return id;
  }

  /** Every route of the merchant portal, with the shop's real ids. */
  function portalRoutes(): { method: 'get' | 'post' | 'put' | 'patch' | 'delete'; path: string }[] {
    return liveRoutes(app)
      .filter((r) => r.permission === 'merchant.portal')
      .map((r) => {
        const [method, template] = r.route.split(' ') as [string, string];
        const path = template.replace(/:(\w+)/g, (_, name: string) =>
          name === 'merchantId'
            ? shop.merchantId
            : name === 'storeId'
              ? shop.storeId
              : randomUUID(),
        );
        return { method: method.toLowerCase() as 'get', path };
      });
  }

  const connect = (token: string) => {
    const socket = io(url, {
      path: REALTIME_PATH,
      auth: { token },
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    return new Promise<number>((resolve, reject) => {
      socket.once('ready', (p: { rooms: number }) => {
        socket.disconnect();
        resolve(p.rooms);
      });
      socket.once('connect_error', (e: Error) => {
        socket.disconnect();
        reject(e);
      });
    });
  };

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    superAdmin = await world.superAdmin();
    geo = await world.geography(ops);
    shop = await world.merchantWithStore(ops, geo);
  });

  afterAll(async () => {
    await app.close();
  });

  it('an owner without a factor is held at enrolment in merchant web and reaches no portal route', async () => {
    const owner = await member(shop.merchantId, 'OWNER');
    const session = await signIn(owner.email, 'MERCHANT_WEB');
    expect(session.mfa).toBe('ENROLLMENT_REQUIRED');
    const me = await get(session.auth, '/me').expect(200);
    expect(me.body.data).toMatchObject({ mfaState: 'ENROLLMENT_REQUIRED', mfaRequired: true });

    const routes = portalRoutes();
    expect(routes.length).toBeGreaterThan(30);
    for (const { method, path } of routes) {
      const res = await http()[method](`/api/v1${path}`).set(session.auth).send({});
      expect([path, res.status, res.body.error?.code]).toEqual([path, 403, 'MFA_REQUIRED']);
    }
    await expect(connect(session.accessToken)).rejects.toThrow('UNAUTHENTICATED');
    // Sign-in again changes nothing, and refreshing keeps the same state.
    expect((await signIn(owner.email, 'MERCHANT_WEB')).mfa).toBe('ENROLLMENT_REQUIRED');
  });

  it('the same person in the customer app is not asked to enrol, and has no owner rights there', async () => {
    const owner = await member(shop.merchantId, 'OWNER');
    const session = await signIn(owner.phone, 'CUSTOMER_APP');
    expect(session.mfa).toBe('SATISFIED');
    await get(session.auth, '/me').expect(200);
    for (const { method, path } of portalRoutes()) {
      const res = await http()[method](`/api/v1${path}`).set(session.auth).send({});
      expect([path, res.status]).toEqual([path, 403]);
    }
    for (const purpose of ['MERCHANT_DOCUMENT', 'PRODUCT_IMAGE']) {
      const res = await post(session.auth, '/files/uploads', {
        purpose,
        contentType: 'image/png',
        sizeBytes: 100,
      });
      expect([403, 503]).toContain(res.status);
    }

    // The single authority refuses the owner membership itself, whoever asks it.
    const access = app.get(MembershipAccess);
    const who = { userId: owner.userId, mfaVerified: false, stepUpMethod: 'password' as const };
    await expect(
      access.forMerchant(who, shop.merchantId, 'members.manage', {
        write: false,
      }),
    ).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    await expect(
      access.forStore(who, shop.storeId, 'merchant.view', { write: false }),
    ).rejects.toMatchObject({ code: 'MFA_REQUIRED' });
    await expect(access.listFor(who)).resolves.toEqual([]);
    await expect(access.storeIdsFor(who)).resolves.toEqual([]);
  });

  it('allows everything after enrolment, and asks the next session for the code', async () => {
    const owner = await member(shop.merchantId, 'OWNER');
    const first = await signIn(owner.email, 'MERCHANT_WEB');
    const { recoveryCodes } = await enrol(first.auth);
    await get(first.auth, `/merchant/merchants/${shop.merchantId}/members`).expect(200);
    const mine = await get(first.auth, '/merchant/memberships').expect(200);
    expect(mine.body.data).toHaveLength(1);
    await expect(connect(first.accessToken)).resolves.toBe(3);

    const next = await signIn(owner.email, 'MERCHANT_WEB');
    expect(next.mfa).toBe('PENDING_VERIFICATION');
    await get(next.auth, '/merchant/memberships').expect(403);
    await expect(connect(next.accessToken)).rejects.toThrow('UNAUTHENTICATED');
    // A pending session proves nothing about settings either.
    await post(next.auth, '/auth/step-up', { password: PASSWORD }).expect(409);
    await post(next.auth, '/me/mfa/totp/enroll').expect(403);
    await post(next.auth, '/auth/mfa/verify', { recoveryCode: recoveryCodes[0] }).expect(200);
    await get(next.auth, '/merchant/memberships').expect(200);
    // The customer app follows the account's existing rule once it has a factor.
    expect((await signIn(owner.phone, 'CUSTOMER_APP')).mfa).toBe('PENDING_VERIFICATION');
  });

  it('leaves managers and staff as they were', async () => {
    for (const role of ['MANAGER', 'STAFF'] as const) {
      const person = await member(shop.merchantId, role);
      const session = await signIn(person.email, 'MERCHANT_WEB');
      expect(session.mfa).toBe('SATISFIED');
      await get(session.auth, `/merchant/stores/${shop.storeId}`).expect(200);
      const me = await get(session.auth, '/me').expect(200);
      expect(me.body.data.mfaRequired).toBe(false);
    }
  });

  it('becoming an owner takes effect on the open session; ceasing to be one lifts the requirement', async () => {
    const person = await member(shop.merchantId, 'MANAGER');
    const session = await signIn(person.email, 'MERCHANT_WEB');
    await get(session.auth, `/merchant/stores/${shop.storeId}`).expect(200);

    const other = await newMerchant();
    const invitation = await post(ops, `/admin/merchants/${other}/invitations`, {
      email: person.email,
      role: 'OWNER',
    }).expect(201);
    await post(session.auth, '/me/merchant-invitations/accept', {
      token: invitation.body.data.token,
    }).expect(200);

    const refused = await get(session.auth, `/merchant/stores/${shop.storeId}`).expect(403);
    expect(refused.body.error).toMatchObject({
      code: 'MFA_REQUIRED',
      details: [{ field: 'mfa', issue: 'ENROLLMENT_REQUIRED' }],
    });

    // Ownership ends (another owner exists): the requirement goes, at once.
    await member(other, 'OWNER');
    const row = await prisma.merchantMember.findFirstOrThrow({
      where: { merchantId: other, userId: person.userId },
    });
    await prisma.merchantMember.update({ where: { id: row.id }, data: { status: 'REMOVED' } });
    await get(session.auth, `/merchant/stores/${shop.storeId}`).expect(200);
  });

  it('keeps the factor when ownership ends', async () => {
    const owner = await member(shop.merchantId, 'OWNER');
    await enrol((await signIn(owner.email, 'MERCHANT_WEB')).auth);
    await prisma.merchantMember.updateMany({
      where: { userId: owner.userId },
      data: { role: 'MANAGER' },
    });
    expect((await signIn(owner.email, 'MERCHANT_WEB')).mfa).toBe('PENDING_VERIFICATION');
  });

  describe('fresh proof before changing sign-in settings', () => {
    const stale = (sessionId: string) =>
      prisma.userSession.update({
        where: { id: sessionId },
        data: { recentAuthAt: new Date(Date.now() - 3_600_000) },
      });

    it('enrolment needs it: a password step-up works before there is a factor', async () => {
      const owner = await member(shop.merchantId, 'OWNER');
      const session = await signIn(owner.email, 'MERCHANT_WEB');
      await stale(session.sessionId);
      for (const path of ['/me/mfa/totp/enroll', '/me/mfa/totp/activate']) {
        const res = await post(session.auth, path, { code: '000000' }).expect(403);
        expect(res.body.error.code).toBe('RECENT_AUTH_REQUIRED');
      }
      await post(session.auth, '/auth/step-up', { password: 'not the passphrase' }).expect(422);
      await post(session.auth, '/auth/step-up', { password: PASSWORD }).expect(200);
      await enrol(session.auth);
    });

    it('phone and email changes need it, and the second factor where there is one', async () => {
      const person = await world.customer();
      const sessions = await prisma.userSession.findMany({ where: { userId: person.userId } });
      await stale(sessions[0]!.id);
      const changes: [string, string][] = [
        ['/me/phone/change', await unusedPhone(prisma)],
        ['/me/email/change', `new-${rand()}@example.test`],
      ];
      for (const [path, value] of changes) {
        const res = await post(person.auth, path, { value, currentPassword: PASSWORD }).expect(403);
        expect(res.body.error).toMatchObject({
          code: 'RECENT_AUTH_REQUIRED',
          details: [{ field: 'method', issue: 'password' }],
        });
      }
      expect(
        await prisma.verificationChallenge.count({
          where: { userId: person.userId, purpose: { in: ['CHANGE_PHONE', 'CHANGE_EMAIL'] } },
        }),
      ).toBe(0);
      await post(person.auth, '/auth/step-up', { password: PASSWORD }).expect(200);
      for (const [path, value] of changes) {
        await post(person.auth, path, { value, currentPassword: PASSWORD }).expect(202);
      }

      const owner = await member(shop.merchantId, 'OWNER');
      const session = await signIn(owner.email, 'MERCHANT_WEB');
      const { secret } = await enrol(session.auth);
      await stale(session.sessionId);
      const body = { value: await unusedPhone(prisma), currentPassword: PASSWORD };
      const res = await post(session.auth, '/me/phone/change', body).expect(403);
      expect(res.body.error.details).toEqual([{ field: 'method', issue: 'totp' }]);
      await post(session.auth, '/auth/step-up', { password: PASSWORD }).expect(422);
      // The next time step: the enrolment spent the present one.
      const code = new OTPAuth.TOTP({ secret }).generate({ timestamp: Date.now() + 30_000 });
      await post(session.auth, '/auth/step-up', { code }).expect(200);
      await post(session.auth, '/me/phone/change', body).expect(202);
    });
  });

  describe('turning it off and new recovery codes', () => {
    it('a manager may replace the codes and turn it off; other sessions end', async () => {
      const person = await member(shop.merchantId, 'MANAGER');
      const session = await signIn(person.email, 'MERCHANT_WEB');
      await post(session.auth, '/me/mfa/recovery-codes').expect(409);
      const { recoveryCodes } = await enrol(session.auth);

      const replaced = await post(session.auth, '/me/mfa/recovery-codes').expect(200);
      const fresh = replaced.body.data.recoveryCodes as string[];
      expect(fresh).toHaveLength(10);
      const pending = await signIn(person.email, 'MERCHANT_WEB');
      await post(pending.auth, '/auth/mfa/verify', { recoveryCode: recoveryCodes[0] }).expect(422);

      await http().delete('/api/v1/me/mfa/totp').set(pending.auth).expect(403);
      await http().delete('/api/v1/me/mfa/totp').set(session.auth).expect(200);
      // The session that was still waiting for a code did not become a full one.
      await get(pending.auth, '/me').expect(401);
      await get(session.auth, '/merchant/memberships').expect(200);
      expect((await signIn(person.email, 'MERCHANT_WEB')).mfa).toBe('SATISFIED');
      expect(await prisma.mfaRecoveryCode.count({ where: { userId: person.userId } })).toBe(0);
    });

    it('needs a fresh proof, and is refused to owners and staff', async () => {
      const owner = await member(shop.merchantId, 'OWNER');
      const session = await signIn(owner.email, 'MERCHANT_WEB');
      await enrol(session.auth);
      await stale(session.sessionId);
      for (const res of [
        await http().delete('/api/v1/me/mfa/totp').set(session.auth),
        await post(session.auth, '/me/mfa/recovery-codes'),
      ]) {
        expect([res.status, res.body.error.code]).toEqual([403, 'RECENT_AUTH_REQUIRED']);
      }
      await prisma.userSession.update({
        where: { id: session.sessionId },
        data: { recentAuthAt: new Date() },
      });
      for (const auth of [session.auth, ops]) {
        await prisma.userSession.updateMany({ data: { recentAuthAt: new Date() }, where: {} });
        const res = await http().delete('/api/v1/me/mfa/totp').set(auth).expect(422);
        expect(res.body.error.code).toBe('MFA_CANNOT_BE_DISABLED');
      }
    });

    const stale = (sessionId: string) =>
      prisma.userSession.update({
        where: { id: sessionId },
        data: { recentAuthAt: new Date(Date.now() - 3_600_000) },
      });
  });

  describe('the holder is told when the factor is added or turned off', () => {
    /** The notices queued for an account since it was created: [event, what it says]. */
    const told = async (userId: string) =>
      (
        await prisma.outboxMessage.findMany({
          where: { aggregateId: userId, eventType: { startsWith: 'identity.account_' } },
          orderBy: { createdAt: 'asc' },
        })
      ).map((e) => {
        const p = e.payload as { type?: string; notice?: string };
        return `${e.eventType.slice('identity.'.length)} ${p.type ?? p.notice ?? ''}`;
      });

    it('by email, or by SMS without one; new recovery codes only in the app', async () => {
      const person = await member(shop.merchantId, 'MANAGER');
      const session = await signIn(person.email, 'MERCHANT_WEB');
      await enrol(session.auth);
      expect((await told(person.userId)).sort()).toEqual([
        'account_notice MFA_ENABLED',
        'account_security_changed ACCOUNT_MFA_ENABLED',
      ]);
      await prisma.outboxMessage.deleteMany({ where: { aggregateId: person.userId } });
      await post(session.auth, '/me/mfa/recovery-codes').expect(200);
      expect(await told(person.userId)).toEqual([
        'account_security_changed ACCOUNT_RECOVERY_CODES_REPLACED',
      ]);
      await prisma.outboxMessage.deleteMany({ where: { aggregateId: person.userId } });
      await http().delete('/api/v1/me/mfa/totp').set(session.auth).expect(200);
      expect((await told(person.userId)).sort()).toEqual([
        'account_notice MFA_DISABLED',
        'account_security_changed ACCOUNT_MFA_DISABLED',
      ]);

      const customer = await world.customer();
      await enrol(customer.auth);
      expect((await told(customer.userId)).sort()).toEqual([
        'account_security_changed ACCOUNT_MFA_ENABLED',
        'account_sms_notice MFA_ENABLED',
      ]);
      const events = await prisma.outboxMessage.findMany({
        where: { aggregateId: customer.userId },
      });
      expect(JSON.stringify(events.map((e) => e.payload))).not.toContain(customer.phone);
    });
  });

  describe('reset of a lost second factor', () => {
    const body = { reason: 'Phone lost, ticket 12', identityCheck: 'ONBOARDING_DOCUMENTS' };
    const reset = (auth: Auth, userId: string, input: object = body) =>
      post(auth, `/admin/users/${userId}/mfa/reset`, input);

    it('only a super administrator, never for themself, with a reason and a proof of identity', async () => {
      const owner = await member(shop.merchantId, 'OWNER');
      await enrol((await signIn(owner.email, 'MERCHANT_WEB')).auth);
      for (const role of ['OPS_ADMIN', 'FINANCE', 'SUPPORT'] as const) {
        await reset(await world.staff(role), owner.userId).expect(403);
      }
      await reset(shop.owner, owner.userId).expect(403);
      const me = await get(superAdmin, '/me').expect(200);
      await reset(superAdmin, me.body.data.id as string).expect(403);
      await reset(superAdmin, owner.userId, { reason: body.reason }).expect(400);
      await reset(superAdmin, owner.userId, { ...body, identityCheck: 'PHONE_CALL' }).expect(400);
      await reset(superAdmin, owner.userId, { identityCheck: 'IN_PERSON' }).expect(400);
      await reset(superAdmin, randomUUID()).expect(404);
      const noFactor = await member(shop.merchantId, 'STAFF');
      await reset(superAdmin, noFactor.userId).expect(409);

      const stale = await world.staff('SUPER_ADMIN');
      const id = (await get(stale, '/me').expect(200)).body.data.id as string;
      await prisma.userSession.updateMany({
        where: { userId: id },
        data: { recentAuthAt: new Date(Date.now() - 3_600_000) },
      });
      const res = await reset(stale, owner.userId).expect(403);
      expect(res.body.error.code).toBe('RECENT_AUTH_REQUIRED');
    });

    it('removes the factor and codes, ends every session, is audited and told; enrolment comes first', async () => {
      const owner = await member(shop.merchantId, 'OWNER');
      const console = await signIn(owner.email, 'MERCHANT_WEB');
      const { recoveryCodes } = await enrol(console.auth);
      const phone = await signIn(owner.phone, 'CUSTOMER_APP');

      await reset(superAdmin, owner.userId).expect(200);

      await get(console.auth, '/me').expect(401);
      await get(phone.auth, '/me').expect(401);
      const user = await prisma.user.findUniqueOrThrow({ where: { id: owner.userId } });
      expect([user.mfaEnabledAt, user.mfaSecretEnc, user.mfaLastUsedStep]).toEqual([
        null,
        null,
        null,
      ]);
      expect(await prisma.mfaRecoveryCode.count({ where: { userId: owner.userId } })).toBe(0);

      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { action: 'user.mfa_reset', resourceId: owner.userId },
      });
      expect(audit.metadata).toEqual(body);
      const events = await prisma.outboxMessage.findMany({
        where: { aggregateId: owner.userId },
        orderBy: { createdAt: 'asc' },
      });
      const told = events.filter(
        (e) =>
          e.eventType === 'identity.account_security_changed' &&
          (e.payload as { type?: string }).type === 'ACCOUNT_MFA_RESET',
      );
      expect(told).toHaveLength(1);
      expect(events.some((e) => e.eventType === 'identity.account_notice')).toBe(true);
      expect(events.some((e) => e.eventType === 'identity.sessions_revoked')).toBe(true);

      const planned = plan(
        { eventType: told[0]!.eventType, payload: told[0]!.payload as Record<string, unknown> },
        null,
      );
      expect(planned.map((n) => [n.app, n.type, n.userId])).toEqual([
        ['CUSTOMER_APP', 'ACCOUNT_MFA_RESET', owner.userId],
        ['MERCHANT_WEB', 'ACCOUNT_MFA_RESET', owner.userId],
      ]);

      const after = await signIn(owner.email, 'MERCHANT_WEB');
      expect(after.mfa).toBe('ENROLLMENT_REQUIRED');
      await get(after.auth, '/merchant/memberships').expect(403);
      // The old codes are dead, also once a new factor exists.
      await post(after.auth, '/auth/mfa/verify', { recoveryCode: recoveryCodes[0] }).expect(409);
      await enrol(after.auth);
      const next = await signIn(owner.email, 'MERCHANT_WEB');
      await post(next.auth, '/auth/mfa/verify', { recoveryCode: recoveryCodes[1] }).expect(422);
    });

    it('a staff account enrols again before anything else', async () => {
      const finance = await world.staff('FINANCE');
      const me = (await get(finance, '/me').expect(200)).body.data as { id: string; email: string };
      await reset(superAdmin, me.id).expect(200);
      await get(finance, '/me').expect(401);
      const after = await signIn(me.email, 'ADMIN_WEB');
      expect(after.mfa).toBe('ENROLLMENT_REQUIRED');
      await get(after.auth, `/admin/users/${me.id}`).expect(403);
      await secondFactor(app, me.email, after);
      await get(after.auth, '/me').expect(200);
    });
  });
});
