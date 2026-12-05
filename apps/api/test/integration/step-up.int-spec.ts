import type { INestApplication } from '@nestjs/common';
import * as OTPAuth from 'otpauth';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { marketplace } from '../helpers/marketplace.js';

/** T-AUTH-018/020: sensitive actions need a recent proof of identity. */
describe('Step-up authentication (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  const PASSWORD = 'step up long test passphrase';
  const http = () => world.http();

  /** A staff account with MFA, signed in; returns what is needed to act and to confirm. */
  async function signedIn(role: 'SUPER_ADMIN' | 'SUPPORT') {
    const email = `stepup-${role.toLowerCase()}-${Date.now()}@example.test`;
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: role,
        roles: { create: [{ role }] },
      },
    });
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    const code = totp.generate();
    await http().post('/api/v1/me/mfa/totp/activate').set(auth).send({ code }).expect(200);
    return {
      auth,
      userId: user.id,
      usedCode: code,
      // The next time step: each one is accepted only once.
      nextCode: () => totp.generate({ timestamp: Date.now() + 30_000 }),
      refreshToken: login.body.data.refreshToken as string,
    };
  }

  const makeStale = (userId: string) =>
    prisma.userSession.updateMany({
      where: { userId },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    world = marketplace(app);
  });

  afterAll(async () => {
    await app.close();
  });

  it('refuses when stale, is not renewed by refresh, and is renewed by a new code only', async () => {
    const admin = await signedIn('SUPER_ADMIN');
    // Roles of another account: nobody may change their own.
    const other = await signedIn('SUPPORT');
    const grant = (auth: { Authorization: string }) =>
      http().post(`/api/v1/admin/users/${other.userId}/roles`).set(auth).send({ role: 'FINANCE' });
    expect((await grant(admin.auth)).status).not.toBe(403);

    await makeStale(admin.userId);
    const refused = await grant(admin.auth);
    expect(refused.status).toBe(403);
    expect(refused.body.error.code).toBe('RECENT_AUTH_REQUIRED');
    expect(refused.body.error.details).toEqual([{ field: 'method', issue: 'totp' }]);

    const refreshed = await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: admin.refreshToken })
      .expect(200);
    const auth = { Authorization: `Bearer ${refreshed.body.data.accessToken as string}` };
    expect((await grant(auth)).body.error.code).toBe('RECENT_AUTH_REQUIRED');

    const stepUp = (body: object) => http().post('/api/v1/auth/step-up').set(auth).send(body);
    // The password is not enough for an account with MFA, and a used code is not accepted again.
    expect((await stepUp({ password: PASSWORD })).body.error.code).toBe('STEP_UP_FAILED');
    expect((await stepUp({ code: admin.usedCode })).body.error.code).toBe('STEP_UP_FAILED');
    expect((await stepUp({ code: admin.nextCode() })).status).toBe(200);
    expect((await grant(auth)).status).not.toBe(403);
    expect(
      await prisma.auditLog.count({ where: { action: 'auth.step_up', actorId: admin.userId } }),
    ).toBe(1);
  });

  it('gates financial policies but not operational ones, and says forbidden first', async () => {
    const admin = await signedIn('SUPER_ADMIN');
    const support = await signedIn('SUPPORT');
    await makeStale(admin.userId);
    await makeStale(support.userId);
    const change = (key: string) =>
      http()
        .put(`/api/v1/admin/policies/${key}/scopes/PLATFORM`)
        .set(admin.auth)
        .send({ value: null, reason: 'Step-up test', expectedRevision: 999_999 });
    expect((await change('courier.cash_remittance')).body.error.code).toBe('RECENT_AUTH_REQUIRED');
    // Operational: reaches the revision check.
    expect((await change('checkout.quote')).body.error.code).toBe('POLICY_REVISION_CONFLICT');
    const denied = await http()
      .post('/api/v1/admin/pricing/commission-rules')
      .set(support.auth)
      .send({});
    expect(denied.body.error.code).toBe('FORBIDDEN');
  });
});
