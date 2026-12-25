import type { INestApplication } from '@nestjs/common';
import { Test, type TestingModule } from '@nestjs/testing';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { devOtpKey } from '../../src/modules/communications/infrastructure/dev.adapter.js';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { WorkerModule } from '../../src/worker.module.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { emptyEventBacklog } from '../helpers/integration-module.js';
import { randomPhone, unusedPhone } from '../helpers/phones.js';

const PASSWORD = 'correct horse battery staple';
const randomEmail = (prefix: string) => `${prefix}-${randomInt(0, 1e9)}@example.test`;

/** Removes identity rows from previous runs (runtime role has DELETE; audit rows stay). */
async function clearIdentityData(prisma: PrismaService): Promise<void> {
  // Memberships reference users (RESTRICT); merchants, branches and invitations may stay.
  await prisma.merchantMemberStore.deleteMany();
  await prisma.merchantMember.deleteMany();
  await prisma.address.deleteMany();
  // Couriers without delivery history (location rows cascade); delivery records keep theirs.
  await prisma.courierLocationPing.deleteMany();
  await prisma.courierProfileStore.deleteMany();
  await prisma.$executeRawUnsafe(
    'DELETE FROM courier_profiles WHERE user_id NOT IN (SELECT courier_id FROM delivery_offers UNION SELECT courier_id FROM delivery_assignments UNION SELECT courier_id FROM policy_revisions WHERE courier_id IS NOT NULL UNION SELECT courier_id FROM courier_own_change_declarations)',
  );
  await prisma.mfaRecoveryCode.deleteMany();
  await prisma.verificationChallenge.deleteMany();
  await prisma.refreshToken.deleteMany();
  await prisma.userSession.deleteMany();
  await prisma.userRoleGrant.deleteMany();
  // Push devices of those accounts (and their deliveries) go too: a run stopped half-way leaves them.
  await prisma.$executeRawUnsafe(
    'DELETE FROM push_deliveries WHERE notification_id IN (SELECT id FROM notifications WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL)) OR device_token_id IN (SELECT id FROM device_tokens WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL))',
  );
  await prisma.$executeRawUnsafe(
    'DELETE FROM device_tokens WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL)',
  );
  // Notifications of accounts this cleanup removes (the rest are kept with their account).
  await prisma.$executeRawUnsafe(
    'DELETE FROM notifications WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL)',
  );
  // Orders keep their customer and deliveries their courier forever (never cascade-deleted), and
  // support records and reviews, which are never deleted either, keep their people (ADR-0040,
  // ADR-0042; a review's author is its order's customer).
  await prisma.$executeRawUnsafe(
    `DELETE FROM users WHERE id NOT IN (
       SELECT customer_id FROM orders
       UNION SELECT user_id FROM courier_profiles
       UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL
       UNION SELECT requester_id FROM support_tickets WHERE requester_id IS NOT NULL
       UNION SELECT opened_by FROM support_tickets
       UNION SELECT assignee_id FROM support_tickets WHERE assignee_id IS NOT NULL
       UNION SELECT resolved_by FROM support_tickets WHERE resolved_by IS NOT NULL
       UNION SELECT author_id FROM support_ticket_messages WHERE author_id IS NOT NULL
       UNION SELECT actor_id FROM support_ticket_events WHERE actor_id IS NOT NULL
       UNION SELECT hidden_by FROM reviews WHERE hidden_by IS NOT NULL
     )`,
  );
}

/** Rate-limit counters live in Redis and outlive a run; tests must not inherit blocks. */
async function clearRateLimits(redis: RedisService): Promise<void> {
  await redis.ping();
  const keys = await redis.client.keys('rl:*');
  if (keys.length) await redis.client.del(...keys);
}

describe('Identity & access (real API + PostgreSQL + Redis + worker)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let prisma: PrismaService;
  let redis: RedisService;
  const http = () => request(app.getHttpServer());

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    // Prisma 7 loads its WASM query compiler lazily via dynamic import(). Jest forbids dynamic
    // imports *between* tests, which is when the background relay loop would trigger it, so
    // warm it up here (inside beforeAll) before the worker starts.
    await prisma.$queryRaw`SELECT 1`;
    await clearRateLimits(redis);
    await clearIdentityData(prisma);
    await emptyEventBacklog(prisma);
    // The real worker (outbox relay + consumer + OTP sender) delivers verification codes.
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await worker.get(PrismaService).$queryRaw`SELECT 1`;
    await worker.init();
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
  });

  /** Waits until the worker has delivered the code for a challenge (dev provider → Redis). */
  async function otpFor(challengeId: string): Promise<string> {
    await redis.ping();
    // Only a guard against a worker that never delivers; the test timeout is 30 s.
    for (let i = 0; i < 250; i += 1) {
      const code = await redis.client.get(devOtpKey(challengeId));
      if (code) return code;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`No OTP delivered for challenge ${challengeId}`);
  }

  async function registerCustomer(requested?: string) {
    const phone = requested ?? (await unusedPhone(prisma));
    const res = await http()
      .post('/api/v1/auth/register')
      .send({ phone, password: PASSWORD, displayName: 'Test Customer' })
      .expect(201);
    return { phone, ...res.body.data } as {
      phone: string;
      userId: string;
      accessToken: string;
      refreshToken: string;
      phoneVerificationId: string;
    };
  }

  async function createSuperAdmin() {
    const email = randomEmail('admin');
    const passwordHash = await app.get(PasswordHasher).hash(PASSWORD);
    const user = await prisma.user.create({
      data: {
        email,
        passwordHash,
        displayName: 'Admin',
        roles: { create: [{ role: 'SUPER_ADMIN' }] },
      },
    });
    return { email, userId: user.id };
  }

  /** Logs in on the admin console and completes TOTP enrollment; returns token + TOTP. */
  async function adminSession(email: string) {
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const token = login.body.data.accessToken as string;
    expect(login.body.data.mfa).toBe('ENROLLMENT_REQUIRED');

    const blocked = await http()
      .get(`/api/v1/admin/users/${login.body.data.sessionId}`)
      .set('Authorization', `Bearer ${token}`)
      .expect(403);
    expect(blocked.body.error.code).toBe('MFA_REQUIRED');

    const enroll = await http()
      .post('/api/v1/me/mfa/totp/enroll')
      .set('Authorization', `Bearer ${token}`)
      .expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    const activatedAt = Date.now();
    const activated = await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set('Authorization', `Bearer ${token}`)
      .send({ code: totp.generate({ timestamp: activatedAt }) })
      .expect(200);
    expect(activated.body.data.recoveryCodes).toHaveLength(10);
    return {
      token,
      totp,
      activatedAt,
      recoveryCodes: activated.body.data.recoveryCodes as string[],
    };
  }

  const me = (token: string) => http().get('/api/v1/me').set('Authorization', `Bearer ${token}`);

  it('registers a customer, normalizes the phone and verifies it with the delivered OTP', async () => {
    const national = `0${(await unusedPhone(prisma)).slice(4)}`; // e.g. 077xxxxxxx
    const customer = await registerCustomer(national);
    const profile = await me(customer.accessToken).expect(200);
    expect(profile.body.data).toMatchObject({
      phone: `+967${national.slice(1)}`,
      phoneVerified: false,
      roles: ['CUSTOMER'],
      permissions: ['addresses.own', 'orders.own', 'support.own'], // computed by the server
    });

    const code = await otpFor(customer.phoneVerificationId);
    const wrong = code === '000000' ? '111111' : '000000';
    await http()
      .post(`/api/v1/me/verifications/${customer.phoneVerificationId}/confirm`)
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .send({ code: wrong })
      .expect(422);
    await http()
      .post(`/api/v1/me/verifications/${customer.phoneVerificationId}/confirm`)
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .send({ code })
      .expect(200);
    expect((await me(customer.accessToken)).body.data.phoneVerified).toBe(true);

    // The plaintext code is never stored; only its HMAC.
    const stored = await prisma.verificationChallenge.findUniqueOrThrow({
      where: { id: customer.phoneVerificationId },
    });
    expect(stored.codeHash).not.toContain(code);
    expect(stored.consumedAt).not.toBeNull();

    // Duplicate registration of the same phone is refused.
    const duplicate = await http()
      .post('/api/v1/auth/register')
      .send({ phone: customer.phone, password: PASSWORD, displayName: 'X' })
      .expect(409);
    expect(duplicate.body.error.code).toBe('IDENTIFIER_UNAVAILABLE');
  });

  it('rotates refresh tokens and revokes the whole session when an old token is reused', async () => {
    const customer = await registerCustomer();
    const first = await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: customer.refreshToken })
      .expect(200);
    const rotated = first.body.data as { accessToken: string; refreshToken: string };
    expect(rotated.refreshToken).not.toBe(customer.refreshToken);
    await me(rotated.accessToken).expect(200);

    // Attacker replays the stolen original token → family revoked.
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: customer.refreshToken })
      .expect(401);
    await me(rotated.accessToken).expect(401); // immediately, no cache
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: rotated.refreshToken })
      .expect(401);
    const audit = await prisma.auditLog.count({
      where: { action: 'auth.refresh_token_reuse_detected', resourceId: first.body.data.sessionId },
    });
    expect(audit).toBe(1);
  });

  it('concurrent refreshes with one token: at most one succeeds', async () => {
    const customer = await registerCustomer();
    const results = await Promise.all(
      Array.from({ length: 5 }, () =>
        http().post('/api/v1/auth/refresh').send({ refreshToken: customer.refreshToken }),
      ),
    );
    expect(results.filter((r) => r.status === 200).length).toBeLessThanOrEqual(1);
  });

  it('logout revokes the access token immediately', async () => {
    const customer = await registerCustomer();
    await http()
      .post('/api/v1/auth/logout')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(200);
    await me(customer.accessToken).expect(401);
  });

  it('locks the account after repeated failures, with generic errors', async () => {
    const customer = await registerCustomer();
    const login = (password: string) =>
      http()
        .post('/api/v1/auth/login')
        .send({ identifier: customer.phone, password, clientType: 'CUSTOMER_APP' });
    for (let i = 0; i < 5; i += 1) {
      const res = await login('wrong password guess').expect(401);
      expect(res.body.error.code).toBe('INVALID_CREDENTIALS');
    }
    // Locked: even the right password is refused with the same generic error.
    expect((await login(PASSWORD).expect(401)).body.error.code).toBe('INVALID_CREDENTIALS');
    // Unknown accounts look identical.
    const unknown = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: randomPhone(), password: PASSWORD, clientType: 'CUSTOMER_APP' })
      .expect(401);
    expect(unknown.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('customers cannot use the courier app or admin endpoints', async () => {
    const customer = await registerCustomer();
    const courierLogin = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: customer.phone, password: PASSWORD, clientType: 'COURIER_APP' })
      .expect(403);
    expect(courierLogin.body.error.code).toBe('CLIENT_NOT_ALLOWED');
    const admin = await http()
      .get(`/api/v1/admin/users/${customer.userId}`)
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(403);
    expect(admin.body.error.code).toBe('FORBIDDEN');
  });

  it('admins need MFA; suspension cuts off a user at the next request; escalation is blocked', async () => {
    const superAdmin = await createSuperAdmin();
    const { token } = await adminSession(superAdmin.email);
    const auth = { Authorization: `Bearer ${token}` };
    const customer = await registerCustomer();

    await http().get(`/api/v1/admin/users/${customer.userId}`).set(auth).expect(200);

    // Suspension: existing access token stops working on the very next request.
    await http()
      .post(`/api/v1/admin/users/${customer.userId}/suspend`)
      .set(auth)
      .send({ reason: 'test' })
      .expect(200);
    await me(customer.accessToken).expect(401);
    await http()
      .post('/api/v1/auth/refresh')
      .send({ refreshToken: customer.refreshToken })
      .expect(401);
    const suspendedLogin = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: customer.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
      .expect(403);
    expect(suspendedLogin.body.error.code).toBe('ACCOUNT_SUSPENDED');

    // Self-modification and removing the last super admin are refused.
    await http()
      .delete(`/api/v1/admin/users/${superAdmin.userId}/roles/SUPER_ADMIN`)
      .set(auth)
      .expect(403);

    // An OPS_ADMIN cannot grant platform roles (privilege escalation).
    const opsEmail = randomEmail('ops');
    const ops = await http()
      .post('/api/v1/admin/staff')
      .set(auth)
      .send({ email: opsEmail, displayName: 'Ops', role: 'OPS_ADMIN' })
      .expect(201);
    await prisma.user.update({
      where: { id: ops.body.data.userId },
      data: { passwordHash: await app.get(PasswordHasher).hash(PASSWORD) },
    });
    const opsSession = await adminSession(opsEmail);
    const escalation = await http()
      .post(`/api/v1/admin/users/${customer.userId}/roles`)
      .set('Authorization', `Bearer ${opsSession.token}`)
      .send({ role: 'SUPER_ADMIN' })
      .expect(403);
    expect(escalation.body.error.code).toBe('FORBIDDEN');
    // …but may onboard a courier (account role).
    await http()
      .post(`/api/v1/admin/users/${customer.userId}/roles`)
      .set('Authorization', `Bearer ${opsSession.token}`)
      .send({ role: 'COURIER' })
      .expect(200);
  });

  it('MFA codes cannot be replayed and repeated failures revoke the session', async () => {
    const superAdmin = await createSuperAdmin();
    const { totp, activatedAt, recoveryCodes } = await adminSession(superAdmin.email);

    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: superAdmin.email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    expect(login.body.data.mfa).toBe('PENDING_VERIFICATION');
    const token = login.body.data.accessToken as string;
    const verify = (body: object) =>
      http().post('/api/v1/auth/mfa/verify').set('Authorization', `Bearer ${token}`).send(body);

    // 112 random bits each (ASVS 11.5.1).
    for (const code of recoveryCodes) expect(code).toMatch(/^[0-9a-f]{4}(-[0-9a-f]{4}){6}$/);
    expect(new Set(recoveryCodes).size).toBe(recoveryCodes.length);

    // Stored with a password hashing function and a salt each, not as the code or a bare hash.
    const stored = await prisma.mfaRecoveryCode.findMany({
      where: { user: { email: superAdmin.email } },
    });
    expect(stored).toHaveLength(recoveryCodes.length);
    expect(stored.every((row) => row.codeHash.startsWith('$argon2id$'))).toBe(true);
    expect(new Set(stored.map((row) => row.codeHash.split('$')[4])).size).toBe(stored.length);

    // The code used for activation (same time step) is a replay.
    // Same time step as activation, regardless of when this runs: always a replay.
    await verify({ code: totp.generate({ timestamp: activatedAt }) }).expect(422);
    // Two requests with one code at once: exactly one of them gets it.
    const rivals = await Promise.all(
      [0, 1].map(async () => {
        const rival = await http()
          .post('/api/v1/auth/login')
          .send({ identifier: superAdmin.email, password: PASSWORD, clientType: 'ADMIN_WEB' })
          .expect(200);
        return rival.body.data.accessToken as string;
      }),
    );
    const outcomes = await Promise.all(
      rivals.map((rival) =>
        http()
          .post('/api/v1/auth/mfa/verify')
          .set('Authorization', `Bearer ${rival}`)
          .send({ recoveryCode: recoveryCodes[1] }),
      ),
    );
    expect(outcomes.map((response) => response.status).sort()).toEqual([200, 422]);
    // A used code stays used.
    await verify({ recoveryCode: recoveryCodes[1] }).expect(422);

    await verify({ recoveryCode: recoveryCodes[0] }).expect(200);
    await me(token).expect(200);

    // A second session: 5 wrong codes → session revoked.
    const second = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: superAdmin.email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(200);
    const secondToken = second.body.data.accessToken as string;
    for (let i = 0; i < 5; i += 1) {
      await http()
        .post('/api/v1/auth/mfa/verify')
        .set('Authorization', `Bearer ${secondToken}`)
        .send({ code: '000000' });
    }
    await me(secondToken).expect(401);
  });

  it('password reset via OTP revokes all sessions and does not reveal accounts', async () => {
    const customer = await registerCustomer();
    const unknown = await http()
      .post('/api/v1/auth/password-reset/request')
      .send({ identifier: randomPhone() })
      .expect(202);
    expect(unknown.body.data.requestId).toMatch(/^[0-9a-f-]{36}$/);

    const reset = await http()
      .post('/api/v1/auth/password-reset/request')
      .send({ identifier: customer.phone })
      .expect(202);
    const requestId = reset.body.data.requestId as string;
    const code = await otpFor(requestId);
    const newPassword = 'a brand new passphrase';
    await http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ requestId, code, newPassword })
      .expect(200);

    await me(customer.accessToken).expect(401);
    const login = (password: string) =>
      http()
        .post('/api/v1/auth/login')
        .send({ identifier: customer.phone, password, clientType: 'CUSTOMER_APP' });
    await login(PASSWORD).expect(401);
    await login(newPassword).expect(200);
    // The reset code proved control of the phone.
    const user = await prisma.user.findUniqueOrThrow({ where: { id: customer.userId } });
    expect(user.phoneVerifiedAt).not.toBeNull();
  });

  it('MFA failures count against the account across sessions (no reset by re-login)', async () => {
    const superAdmin = await createSuperAdmin();
    await adminSession(superAdmin.email);
    const loginAndFail = async (attempts: number) => {
      const login = await http()
        .post('/api/v1/auth/login')
        .send({ identifier: superAdmin.email, password: PASSWORD, clientType: 'ADMIN_WEB' });
      if (login.status !== 200) return login.status;
      for (let i = 0; i < attempts; i += 1) {
        await http()
          .post('/api/v1/auth/mfa/verify')
          .set('Authorization', `Bearer ${login.body.data.accessToken}`)
          .send({ code: '000000' });
      }
      return 200;
    };
    expect(await loginAndFail(3)).toBe(200);
    expect(await loginAndFail(3)).toBe(200); // 6 failures in total → account locked
    const third = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: superAdmin.email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(401);
    expect(third.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('enforces OTP resend cooldown in the database', async () => {
    const customer = await registerCustomer(); // registration already sent one code
    const res = await http()
      .post('/api/v1/me/phone/verification')
      .set('Authorization', `Bearer ${customer.accessToken}`)
      .expect(429);
    expect(res.body.error.code).toBe('OTP_RESEND_TOO_SOON');
  });
});

describe('Auth rate limiting (Redis)', () => {
  let app: INestApplication;
  const saved = process.env.AUTH_RATE_LIMIT_PER_MINUTE;

  beforeAll(async () => {
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = '3';
    app = await createTestApp();
    await clearRateLimits(app.get(RedisService));
  });

  afterAll(async () => {
    process.env.AUTH_RATE_LIMIT_PER_MINUTE = saved;
    await clearRateLimits(app.get(RedisService));
    await app.close();
  });

  it('returns 429 RATE_LIMITED with Retry-After after the limit', async () => {
    const attempt = () =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ identifier: randomPhone(), password: 'x', clientType: 'CUSTOMER_APP' });
    for (let i = 0; i < 3; i += 1) {
      expect((await attempt()).status).toBe(401);
    }
    const limited = await attempt().expect(429);
    expect(limited.body.error.code).toBe('RATE_LIMITED');
    expect(Number(limited.headers['retry-after'])).toBeGreaterThan(0);
  });
});

describe('Redis unavailable', () => {
  let app: INestApplication;
  const saved = process.env.REDIS_URL;

  beforeAll(async () => {
    process.env.REDIS_URL = 'redis://127.0.0.1:6390/1'; // nothing listens here
    app = await createTestApp();
    await app.get(PrismaService).$queryRaw`SELECT 1`;
  });

  afterAll(async () => {
    process.env.REDIS_URL = saved;
    await app.close();
  });

  it('auth works without Redis and rate limiting fails open without delaying requests', async () => {
    const timed = async <T>(fn: () => Promise<T>) => {
      const started = Date.now();
      const result = await fn();
      return { result, ms: Date.now() - started };
    };
    const phone = await unusedPhone(app.get(PrismaService));
    const register = await timed(() =>
      request(app.getHttpServer())
        .post('/api/v1/auth/register')
        .send({ phone, password: PASSWORD, displayName: 'No Redis' }),
    );
    expect(register.result.status).toBe(201);
    const me = await timed(() =>
      request(app.getHttpServer())
        .get('/api/v1/me')
        .set('Authorization', `Bearer ${register.result.body.data.accessToken}`),
    );
    expect(me.result.status).toBe(200);
    const wrongLogin = await timed(() =>
      request(app.getHttpServer())
        .post('/api/v1/auth/login')
        .send({ identifier: phone, password: 'wrong password!', clientType: 'CUSTOMER_APP' }),
    );
    expect(wrongLogin.result.status).toBe(401);
    // Generous bound (argon2 dominates); the old behaviour waited ~2 s per request on Redis.
    expect(Math.max(register.ms, me.ms, wrongLogin.ms)).toBeLessThan(1500);
  });
});
