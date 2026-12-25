import type { INestApplication } from '@nestjs/common';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import request from 'supertest';
import { PasswordHasher } from '../../src/modules/identity/infrastructure/password-hasher.js';
import { AllSessionsRevocation } from '../../src/modules/identity/identity.public.js';
import { AuditLogService } from '../../src/platform/audit/audit-log.service.js';
import { OutboxWriter } from '../../src/platform/messaging/outbox.writer.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { unusedPhone } from '../helpers/phones.js';

/** T-SEC-007: current-password lockout, ending sessions, and context words in passwords. */
describe('Account security (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const PASSWORD = 'account security long passphrase';
  const http = () => request(app.getHttpServer());
  const bearer = (accessToken: string) => ({ Authorization: `Bearer ${accessToken}` });

  interface Tokens {
    accessToken: string;
    refreshToken: string;
    sessionId: string;
  }

  async function account(roles: ('CUSTOMER' | 'SUPPORT' | 'OPS_ADMIN' | 'SUPER_ADMIN')[]) {
    const staff = !roles.includes('CUSTOMER');
    const email = `acct-${randomInt(0, 1e9)}@example.test`;
    const phone = staff ? null : await unusedPhone(prisma);
    const user = await prisma.user.create({
      data: {
        ...(phone ? { phone, phoneVerifiedAt: new Date() } : { email }),
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Someone',
        roles: { create: roles.map((role) => ({ role })) },
      },
    });
    const clientType = staff ? 'ADMIN_WEB' : 'CUSTOMER_APP';
    return { userId: user.id, identifier: phone ?? email, clientType };
  }

  type Account = Awaited<ReturnType<typeof account>>;

  async function signIn(who: Account, extra: Record<string, string> = {}): Promise<Tokens> {
    const res = await http()
      .post('/api/v1/auth/login')
      .send({
        identifier: who.identifier,
        password: PASSWORD,
        clientType: who.clientType,
        ...extra,
      })
      .expect(200);
    return res.body.data as Tokens;
  }

  /** A staff session with its MFA step done, as administration requires. */
  async function staff(role: 'SUPPORT' | 'OPS_ADMIN' | 'SUPER_ADMIN') {
    const who = await account([role]);
    const tokens = await signIn(who);
    const auth = bearer(tokens.accessToken);
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set(auth)
      .send({ code: totp.generate() })
      .expect(200);
    return { ...who, auth };
  }

  const changePassword = (tokens: Tokens, currentPassword: string, newPassword: string) =>
    http()
      .post('/api/v1/me/password')
      .set(bearer(tokens.accessToken))
      .send({ currentPassword, newPassword });

  /** Guesses actually compared with the account's own hash (a locked one compares a dummy). */
  async function watchHash(userId: string) {
    const { passwordHash } = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
    const hasher = app.get(PasswordHasher);
    const original = hasher.verify;
    let compared = 0;
    hasher.verify = (hash, password) => {
      if (hash === passwordHash) compared += 1;
      return original.call(hasher, hash, password);
    };
    return { compared: () => compared, restore: () => (hasher.verify = original) };
  }

  const state = (userId: string) =>
    prisma.user.findUniqueOrThrow({
      where: { id: userId },
      select: { failedLoginCount: true, lockedUntil: true },
    });

  const revokedReason = async (sessionId: string) =>
    (await prisma.userSession.findUniqueOrThrow({ where: { id: sessionId } })).revokedReason;

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
  });

  afterAll(async () => {
    await app.close();
  });

  describe('a wrong current password counts toward the sign-in lockout', () => {
    it('locks after five, keeps the session, and refuses the right password while locked', async () => {
      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);
      for (let i = 0; i < 3; i += 1) {
        await changePassword(tokens, 'not the password', 'another long passphrase').expect(401);
      }
      // Identifier change counts in the same budget.
      for (let i = 0; i < 2; i += 1) {
        await http()
          .post('/api/v1/me/email/change')
          .set(bearer(tokens.accessToken))
          .send({ value: 'new-address@example.test', currentPassword: 'not the password' })
          .expect(401);
      }
      const locked = await state(who.userId);
      expect(locked.failedLoginCount).toBe(5);
      expect(locked.lockedUntil?.getTime()).toBeGreaterThan(Date.now());

      const refused = await changePassword(tokens, PASSWORD, 'another long passphrase');
      expect(refused.status).toBe(401);
      expect(refused.body.error.code).toBe('INVALID_CREDENTIALS');
      await http()
        .post('/api/v1/auth/login')
        .send({ identifier: who.identifier, password: PASSWORD, clientType: who.clientType })
        .expect(401);
      // The session held before the lock stays, and refreshes.
      await http().get('/api/v1/me').set(bearer(tokens.accessToken)).expect(200);
      await http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: tokens.refreshToken })
        .expect(200);
      const audited = await prisma.auditLog.count({
        where: { resourceId: who.userId, action: 'auth.account_locked' },
      });
      expect(audited).toBe(1);
    });

    it('gives the attempt back when the password is right', async () => {
      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);
      for (let i = 0; i < 4; i += 1) {
        await changePassword(tokens, 'not the password', 'another long passphrase').expect(401);
      }
      await changePassword(tokens, PASSWORD, 'another long passphrase').expect(200);
      expect(await state(who.userId)).toEqual({ failedLoginCount: 4, lockedUntil: null });
    });

    it('lets parallel guesses verify no more than the limit', async () => {
      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);
      const hash = await watchHash(who.userId);
      try {
        const answers = await Promise.all(
          Array.from({ length: 20 }, (_, i) =>
            changePassword(tokens, `wrong guess ${i}`, 'another long passphrase'),
          ),
        );
        expect(answers.every((a) => a.status === 401)).toBe(true);
        expect(hash.compared()).toBe(5);
      } finally {
        hash.restore();
      }
      expect((await state(who.userId)).failedLoginCount).toBe(5);
    });

    it('lets parallel sign-in guesses verify no more than the limit', async () => {
      const who = await account(['CUSTOMER']);
      const hash = await watchHash(who.userId);
      const login = (password: string) =>
        http()
          .post('/api/v1/auth/login')
          .send({ identifier: who.identifier, password, clientType: who.clientType });
      try {
        const answers = await Promise.all(
          Array.from({ length: 20 }, (_, i) => login(`wrong guess ${i}`)),
        );
        // The same answer for every one, locked or not, as for an unknown account.
        expect(answers.map((a) => [a.status, a.body.error.code])).toEqual(
          Array.from({ length: 20 }, () => [401, 'INVALID_CREDENTIALS']),
        );
        expect(hash.compared()).toBe(5);
        await login(PASSWORD).expect(401);
      } finally {
        hash.restore();
      }
      expect((await state(who.userId)).failedLoginCount).toBe(5);
      const audit = await prisma.auditLog.findMany({
        where: { resourceId: who.userId, action: { startsWith: 'auth.' } },
      });
      expect(audit.filter((a) => a.action === 'auth.login_failed')).toHaveLength(4);
      expect(audit.filter((a) => a.action === 'auth.account_locked')).toHaveLength(1);
    });

    it('leaves no lock behind five simultaneous right sign-ins', async () => {
      const who = await account(['CUSTOMER']);
      await Promise.all(Array.from({ length: 5 }, () => signIn(who)));
      expect(await state(who.userId)).toEqual({ failedLoginCount: 0, lockedUntil: null });
    });

    it('holds for parallel step-up passwords too', async () => {
      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);
      const hash = await watchHash(who.userId);
      try {
        const answers = await Promise.all(
          Array.from({ length: 12 }, (_, i) =>
            http()
              .post('/api/v1/auth/step-up')
              .set(bearer(tokens.accessToken))
              .send({ password: `wrong guess ${i}` }),
          ),
        );
        expect(answers.every((a) => a.status === 422 || a.status === 401)).toBe(true);
        expect(hash.compared()).toBeLessThanOrEqual(5);
      } finally {
        hash.restore();
      }
      expect((await state(who.userId)).lockedUntil?.getTime()).toBeGreaterThan(Date.now());
    });
  });

  describe('turning MFA on', () => {
    async function twoSessions() {
      const who = await account(['SUPPORT']);
      const other = await signIn(who);
      const present = await signIn(who);
      const auth = bearer(present.accessToken);
      const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(auth).expect(200);
      const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
      return { other, present, auth, code: totp.generate() };
    }

    it('keeps the other sessions unless asked', async () => {
      const { other, auth, code } = await twoSessions();
      await http().post('/api/v1/me/mfa/totp/activate').set(auth).send({ code }).expect(200);
      expect(await revokedReason(other.sessionId)).toBeNull();
    });

    it('ends the other sessions, not this one, when asked', async () => {
      const { other, present, auth, code } = await twoSessions();
      await http()
        .post('/api/v1/me/mfa/totp/activate')
        .set(auth)
        .send({ code, endOtherSessions: true })
        .expect(200);
      expect(await revokedReason(other.sessionId)).toBe('MFA_ENABLED');
      expect(await revokedReason(present.sessionId)).toBeNull();
    });
  });

  describe('staff end an account’s sessions without suspending it', () => {
    const end = (auth: { Authorization: string }, userId: string, reason = 'Lost phone') =>
      http().post(`/api/v1/admin/users/${userId}/sessions/revoke`).set(auth).send({ reason });

    it('ends them all, with a reason, an audit row and the revocation event', async () => {
      const admin = await staff('SUPER_ADMIN');
      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);

      await end(admin.auth, who.userId, '').expect(400);
      await end(admin.auth, who.userId).expect(200);

      await http().get('/api/v1/me').set(bearer(tokens.accessToken)).expect(401);
      expect(await revokedReason(tokens.sessionId)).toBe('ENDED_BY_ADMIN');
      const user = await prisma.user.findUniqueOrThrow({ where: { id: who.userId } });
      expect(user.status).toBe('ACTIVE');
      await signIn(who);
      const audit = await prisma.auditLog.findFirstOrThrow({
        where: { resourceId: who.userId, action: 'user.sessions_ended' },
      });
      expect(audit.metadata).toMatchObject({ reason: 'Lost phone', count: 1 });
      // Realtime sockets and push devices follow this event, as on suspension.
      const events = await prisma.outboxMessage.findMany({
        where: { aggregateId: who.userId, eventType: 'identity.sessions_revoked' },
      });
      expect(events.map((e) => e.payload)).toContainEqual({
        userId: who.userId,
        sessionIds: [tokens.sessionId],
      });
    });

    it('needs the permission, a recent proof, and the right to manage the target', async () => {
      const operations = await staff('OPS_ADMIN');
      const admin = await staff('SUPER_ADMIN');
      const support = await account(['SUPPORT']);
      const who = await account(['CUSTOMER']);

      await end(operations.auth, support.userId).expect(403);
      await end(admin.auth, admin.userId).expect(403);
      await end(admin.auth, '00000000-0000-4000-8000-000000000000').expect(404);

      await prisma.userSession.updateMany({
        where: { userId: admin.userId },
        data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
      });
      const stale = await end(admin.auth, who.userId).expect(403);
      expect(stale.body.error.code).toBe('RECENT_AUTH_REQUIRED');
    });
  });

  describe('ending one of your own sessions (ASVS 7.5.2)', () => {
    it('asks for a recent proof, then ends it', async () => {
      const who = await account(['CUSTOMER']);
      const other = await signIn(who);
      const present = await signIn(who);
      const auth = bearer(present.accessToken);
      const end = () => http().delete(`/api/v1/me/sessions/${other.sessionId}`).set(auth);
      await prisma.userSession.update({
        where: { id: present.sessionId },
        data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
      });

      const refused = await end().expect(403);
      expect(refused.body.error.code).toBe('RECENT_AUTH_REQUIRED');
      expect(await revokedReason(other.sessionId)).toBeNull();
      // A wrong proof does not count.
      await http()
        .post('/api/v1/auth/step-up')
        .set(auth)
        .send({ password: `${PASSWORD}-wrong` })
        .expect(422);
      await end().expect(403);

      await http().post('/api/v1/auth/step-up').set(auth).send({ password: PASSWORD }).expect(200);
      await end().expect(200);
      expect(await revokedReason(other.sessionId)).not.toBeNull();
      await http().get('/api/v1/me').set(bearer(other.accessToken)).expect(401);
    });
  });

  describe('the operator ends every session (ASVS 7.4.5)', () => {
    it('signs out every account once, with an audit row and an event per account', async () => {
      const one = await account(['CUSTOMER']);
      const two = await account(['SUPPORT']);
      const first = await signIn(one);
      const second = await signIn(one);
      const third = await signIn(two);
      const run = () =>
        new AllSessionsRevocation(prisma, app.get(AuditLogService), app.get(OutboxWriter)).run(
          'test incident',
        );

      // Two commands at once end each session once and do not fail.
      const [a, b] = await Promise.all([run(), run()]);
      expect(a.sessions + b.sessions).toBeGreaterThanOrEqual(3);
      for (const tokens of [first, second, third]) {
        expect(await revokedReason(tokens.sessionId)).toBe('ALL_SESSIONS_REVOKED');
        await http().get('/api/v1/me').set(bearer(tokens.accessToken)).expect(401);
      }
      await expect(prisma.userSession.count({ where: { revokedAt: null } })).resolves.toBe(0);
      const events = await prisma.outboxMessage.findMany({
        where: { aggregateId: one.userId, eventType: 'identity.sessions_revoked' },
      });
      expect(events).toHaveLength(1);
      await expect(
        prisma.auditLog.count({ where: { action: 'auth.all_sessions_revoked' } }),
      ).resolves.toBeGreaterThanOrEqual(1);
      // Signing in again works.
      await signIn(one);
    });
  });

  describe('signing in again from the same client', () => {
    it('ends the session whose current refresh token the client sends', async () => {
      const who = await account(['CUSTOMER']);
      const first = await signIn(who);
      const elsewhere = await signIn(who);
      const second = await signIn(who, { presentRefreshToken: first.refreshToken });
      expect(await revokedReason(first.sessionId)).toBe('REPLACED_BY_SIGN_IN');
      expect(await revokedReason(elsewhere.sessionId)).toBeNull();
      expect(await revokedReason(second.sessionId)).toBeNull();
    });

    it('ignores another account’s token, a used one and an unknown one', async () => {
      const who = await account(['CUSTOMER']);
      const other = await account(['CUSTOMER']);
      const theirs = await signIn(other);
      await signIn(who, { presentRefreshToken: theirs.refreshToken });
      expect(await revokedReason(theirs.sessionId)).toBeNull();

      const mine = await signIn(who);
      await http()
        .post('/api/v1/auth/refresh')
        .send({ refreshToken: mine.refreshToken })
        .expect(200);
      await signIn(who, { presentRefreshToken: mine.refreshToken });
      await signIn(who, { presentRefreshToken: 'x'.repeat(43) });
      expect(await revokedReason(mine.sessionId)).toBeNull();
    });

    it('ignores a token of another application', async () => {
      const who = await account(['CUSTOMER']);
      await prisma.userRoleGrant.create({ data: { userId: who.userId, role: 'COURIER' } });
      const customerApp = await signIn(who);
      await signIn(
        { ...who, clientType: 'COURIER_APP' },
        { presentRefreshToken: customerApp.refreshToken },
      );
      expect(await revokedReason(customerApp.sessionId)).toBeNull();
    });
  });

  describe('passwords with words of the account or the platform', () => {
    const register = async (displayName: string, password: string) =>
      http()
        .post('/api/v1/auth/register')
        .send({ phone: await unusedPhone(prisma), password, displayName });

    it('are refused when chosen', async () => {
      for (const [name, password] of [
        ['Samira Haddad', 'my haddad secret 1'],
        ['Nobody', 'the WASSEL secret 1'],
        ['Nobody', 'كلمة وصل السرية ١'],
      ] as const) {
        const res = await register(name, password);
        expect(res.status).toBe(400);
        expect(res.body.error.code).toBe('WEAK_PASSWORD');
      }
      // Parts shorter than four characters say too little.
      expect((await register('Al Bo', 'all bold colours 1')).status).toBe(201);

      const who = await account(['CUSTOMER']);
      const tokens = await signIn(who);
      const res = await changePassword(tokens, PASSWORD, 'someone else entirely');
      expect(res.body.error.code).toBe('WEAK_PASSWORD');
    });
  });
});
