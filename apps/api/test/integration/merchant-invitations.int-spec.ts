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
import { offerStoreTypes } from '../helpers/store-types.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { emptyEventBacklog } from '../helpers/integration-module.js';
import { newRegion } from '../helpers/hierarchy.js';
import { secondFactor } from '../helpers/merchant-mfa.js';

const PASSWORD = 'invitation long passphrase';
const rand = () => randomInt(0, 1e9);
const email = (p: string) => `${p}-${rand()}@example.test`;
type Auth = { Authorization: string };

/**
 * T-AUTH-019 (D-022): an account that already exists accepts a merchant invitation on the
 * standalone page with its password and a code sent to the invited email; every acceptance path
 * re-checks the merchant, the branch scope and the inviter.
 */
describe('Existing-account merchant invitations (real API + PostgreSQL + Redis + worker)', () => {
  let app: INestApplication;
  let worker: TestingModule;
  let prisma: PrismaService;
  let redis: RedisService;
  let ops: Auth;
  let marketId: string;
  let cityId: string;
  const http = () => request(app.getHttpServer());

  async function staffSession(role: 'OPS_ADMIN' | 'SUPPORT'): Promise<Auth & { userId: string }> {
    const address = email(role.toLowerCase());
    const user = await prisma.user.create({
      data: {
        email: address,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: role,
        roles: { create: [{ role }] },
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
    return { ...auth, userId: user.id };
  }

  /** An account that exists before the invitation (e.g. a customer who added an email). */
  async function existingAccount(opts: { verified?: boolean; phone?: boolean } = {}) {
    const address = email('existing');
    const phone = opts.phone ? `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}` : null;
    const user = await prisma.user.create({
      data: {
        email: address,
        phone,
        emailVerifiedAt: opts.verified ? new Date() : null,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Existing',
        roles: { create: [{ role: 'CUSTOMER' }] },
      },
    });
    return { email: address, phone, userId: user.id };
  }

  function merchantLogin(address: string, password = PASSWORD) {
    return http()
      .post('/api/v1/auth/login')
      .send({ identifier: address, password, clientType: 'MERCHANT_WEB' });
  }

  async function store(merchantId: string) {
    const res = await http()
      .post(`/api/v1/admin/merchants/${merchantId}/stores`)
      .set(ops)
      .send({
        name: `Branch ${rand()}`,
        kind: 'GROCERY',
        cityId,
        addressText: 'Crater, Queen Arwa Street',
        location: { lat: 12.7797, lng: 45.0367 },
        deliveryMode: 'PLATFORM_ONLY',
        prepTimeMinutes: 20,
      })
      .expect(201);
    return res.body.data.id as string;
  }

  async function setMerchantStatus(merchantId: string, status: string) {
    await http()
      .post(`/api/v1/admin/merchants/${merchantId}/status`)
      .set(ops)
      .send({ status, reason: 'test step' })
      .expect(200);
  }

  async function invite(auth: Auth, path: string, body: Record<string, unknown>) {
    const res = await http().post(path).set(auth).send(body).expect(201);
    return res.body.data.token as string;
  }

  async function acceptNew(token: string) {
    return http()
      .post('/api/v1/merchant-invitations/accept')
      .send({ token, password: PASSWORD, displayName: 'New member' });
  }

  /** An ACTIVE merchant with two branches and a signed-in owner (created by invitation). */
  async function merchantWithOwner() {
    const res = await http()
      .post('/api/v1/admin/merchants')
      .set(ops)
      .send({ name: `Merchant ${rand()}`, nameAr: 'تاجر', marketId })
      .expect(201);
    const merchantId = res.body.data.id as string;
    const s1 = await store(merchantId);
    const s2 = await store(merchantId);
    await setMerchantStatus(merchantId, 'ACTIVE');
    const ownerEmail = email('owner');
    const token = await invite(ops, `/api/v1/admin/merchants/${merchantId}/invitations`, {
      email: ownerEmail,
      role: 'OWNER',
    });
    expect((await acceptNew(token)).status).toBe(200);
    const login = await merchantLogin(ownerEmail).expect(200);
    const owner = await secondFactor(app, ownerEmail, login.body.data);
    return { merchantId, s1, s2, owner, ownerEmail };
  }

  const inviteStaff = (owner: Auth, merchantId: string, to: string, storeIds: string[]) =>
    invite(owner, `/api/v1/merchant/merchants/${merchantId}/invitations`, {
      email: to,
      role: 'STAFF',
      storeIds,
    });

  const requestCode = (token: string, password = PASSWORD) =>
    http().post('/api/v1/merchant-invitations/existing-account/code').send({ token, password });

  const acceptExisting = (token: string, challengeId: string, code: string) =>
    http()
      .post('/api/v1/merchant-invitations/existing-account/accept')
      .send({ token, challengeId, code });

  /** Waits until the worker has delivered the code (development provider → Redis). */
  async function codeFor(challengeId: string): Promise<string> {
    for (let i = 0; i < 100; i += 1) {
      const code = await redis.client.get(devOtpKey(challengeId));
      if (code) return code;
      await new Promise((r) => setTimeout(r, 100));
    }
    throw new Error(`No code delivered for challenge ${challengeId}`);
  }

  async function codeStep(token: string) {
    const res = await requestCode(token).expect(200);
    const challengeId = res.body.data.challengeId as string;
    return { challengeId, code: await codeFor(challengeId) };
  }

  const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    redis = app.get(RedisService);
    await prisma.$queryRaw`SELECT 1`;
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    await worker.get(PrismaService).$queryRaw`SELECT 1`;
    await emptyEventBacklog(prisma);
    await worker.init();

    ops = await staffSession('OPS_ADMIN');
    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(ops)
      .send({
        code: `inv-${rand()}`,
        name: 'Invitations',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    marketId = market.body.data.id as string;
    await offerStoreTypes(app, ops, marketId);
    const city = await http()
      .post('/api/v1/admin/geo/cities')
      .set(ops)
      .send({
        code: `ic-${rand()}`,
        nameAr: 'عدن',
        nameEn: 'Aden',
        timezone: 'Asia/Aden',
        marketId,
        regionId: await newRegion(http, ops),
        status: 'ACTIVE',
      })
      .expect(201);
    cityId = city.body.data.id as string;
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
  });

  it('an existing account proves the invited mailbox and becomes a member; then signs in to merchant web', async () => {
    const { merchantId, s1, owner } = await merchantWithOwner();
    const account = await existingAccount();
    const token = await inviteStaff(owner, merchantId, account.email, [s1]);

    // Before: the account cannot use merchant web, and the new-account form refuses it.
    expect((await merchantLogin(account.email)).body.error.code).toBe('CLIENT_NOT_ALLOWED');
    expect((await acceptNew(token)).body.error.code).toBe('INVITATION_REQUIRES_SIGN_IN');

    // Wrong password: generic error, counted toward the login lockout; no code sent.
    const bad = await requestCode(token, 'not the password at all').expect(401);
    expect(bad.body.error.code).toBe('INVALID_CREDENTIALS');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: account.userId } })).failedLoginCount,
    ).toBe(1);

    const { challengeId, code } = await codeStep(token);
    const challenge = await prisma.verificationChallenge.findUniqueOrThrow({
      where: { id: challengeId },
    });
    expect(challenge).toMatchObject({
      purpose: 'ACCEPT_INVITATION',
      channel: 'EMAIL',
      target: account.email,
      userId: account.userId,
    });
    // The merchant's market travels with the code, for that market's template (ADR-0026).
    const queued = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: challengeId },
    });
    expect(queued.payload).toEqual({ challengeId, marketId });

    // Wrong code: refused, nothing granted.
    const badCode = await acceptExisting(token, challengeId, wrong(code)).expect(422);
    expect(badCode.body.error.code).toBe('VERIFICATION_FAILED');
    expect(await prisma.merchantMember.count({ where: { userId: account.userId } })).toBe(0);

    const ok = await acceptExisting(token, challengeId, code).expect(200);
    expect(ok.body.data).toEqual({ merchantId });

    const user = await prisma.user.findUniqueOrThrow({
      where: { id: account.userId },
      include: { roles: true },
    });
    expect(user.emailVerifiedAt).not.toBeNull(); // the code proved the mailbox
    expect(user.roles.map((r) => r.role).sort()).toEqual(['CUSTOMER', 'MERCHANT']);
    const member = await prisma.merchantMember.findFirstOrThrow({
      where: { merchantId, userId: account.userId },
      include: { stores: true },
    });
    expect(member).toMatchObject({ role: 'STAFF', status: 'ACTIVE', allBranches: false });
    expect(member.stores.map((s) => s.storeId)).toEqual([s1]);
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'merchant.invitation_accepted', actorId: account.userId },
    });
    expect(audit.metadata).toMatchObject({ newAccount: false, method: 'EMAIL_CODE' });
    expect(
      (await prisma.verificationChallenge.findUniqueOrThrow({ where: { id: challengeId } }))
        .consumedAt,
    ).not.toBeNull();

    // Single use: the token and the code cannot be replayed.
    expect((await acceptExisting(token, challengeId, code)).body.error.code).toBe(
      'INVITATION_NOT_VALID',
    );
    expect((await requestCode(token)).body.error.code).toBe('INVITATION_NOT_VALID');

    // Now merchant web works with the same password (no new account was made).
    const login = await merchantLogin(account.email).expect(200);
    const auth = { Authorization: `Bearer ${login.body.data.accessToken as string}` };
    const mine = await http().get('/api/v1/merchant/memberships').set(auth).expect(200);
    expect((mine.body.data as Array<{ merchantId: string }>).map((m) => m.merchantId)).toEqual([
      merchantId,
    ]);
    expect(await prisma.user.count({ where: { email: account.email } })).toBe(1);
  });

  it('checks the invitation before any password work; wrong passwords here lock normal login', async () => {
    const { merchantId, s1, owner } = await merchantWithOwner();
    const account = await existingAccount();
    const token = await inviteStaff(owner, merchantId, account.email, [s1]);

    // A bad token is refused without touching the account.
    const forged = await requestCode('x'.repeat(43), 'wrong password').expect(422);
    expect(forged.body.error.code).toBe('INVITATION_NOT_VALID');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: account.userId } })).failedLoginCount,
    ).toBe(0);

    // An invitation for an email without an account: generic credentials error.
    const nobody = await inviteStaff(owner, merchantId, email('nobody'), [s1]);
    expect((await requestCode(nobody)).body.error.code).toBe('INVALID_CREDENTIALS');

    // Five wrong passwords on the invitation page lock the account for every sign-in.
    for (let i = 0; i < 5; i += 1) {
      expect((await requestCode(token, `wrong password ${i}`)).body.error.code).toBe(
        'INVALID_CREDENTIALS',
      );
    }
    const locked = await prisma.user.findUniqueOrThrow({ where: { id: account.userId } });
    expect(locked.failedLoginCount).toBe(5);
    expect(locked.lockedUntil!.getTime()).toBeGreaterThan(Date.now());
    expect((await requestCode(token)).body.error.code).toBe('INVALID_CREDENTIALS');
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: account.email, password: PASSWORD, clientType: 'ADMIN_WEB' })
      .expect(401);
    expect(login.body.error.code).toBe('INVALID_CREDENTIALS');
  });

  it('a code only works for its own account, mailbox and purpose', async () => {
    const { merchantId, s1, owner } = await merchantWithOwner();
    const a = await existingAccount();
    const b = await existingAccount({ phone: true });
    const tokenA = await inviteStaff(owner, merchantId, a.email, [s1]);
    const tokenB = await inviteStaff(owner, merchantId, b.email, [s1]);

    // A's code cannot accept B's invitation.
    const proofA = await codeStep(tokenA);
    expect((await acceptExisting(tokenB, proofA.challengeId, proofA.code)).body.error.code).toBe(
      'VERIFICATION_FAILED',
    );

    // B's ordinary email-verification code cannot accept B's invitation ...
    const customer = await http()
      .post('/api/v1/auth/login')
      .send({ identifier: b.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' })
      .expect(200);
    const bAuth = { Authorization: `Bearer ${customer.body.data.accessToken as string}` };
    const verify = await http().post('/api/v1/me/email/verification').set(bAuth).expect(202);
    const verifyId = verify.body.data.challengeId as string;
    const verifyCode = await codeFor(verifyId);
    expect((await acceptExisting(tokenB, verifyId, verifyCode)).body.error.code).toBe(
      'VERIFICATION_FAILED',
    );

    // ... and an invitation code cannot be confirmed as an ordinary verification.
    const proofB = await codeStep(tokenB);
    const confirm = await http()
      .post(`/api/v1/me/verifications/${proofB.challengeId}/confirm`)
      .set(bAuth)
      .send({ code: proofB.code })
      .expect(422);
    expect(confirm.body.error.code).toBe('VERIFICATION_FAILED');
    expect(
      (await prisma.user.findUniqueOrThrow({ where: { id: b.userId } })).emailVerifiedAt,
    ).toBeNull();

    // Each code still works for its own invitation.
    expect((await acceptExisting(tokenA, proofA.challengeId, proofA.code)).status).toBe(200);
    expect((await acceptExisting(tokenB, proofB.challengeId, proofB.code)).status).toBe(200);
  });

  it('re-checks the merchant, the branch scope and the inviter at acceptance (all paths)', async () => {
    const { merchantId, s1, s2, owner } = await merchantWithOwner();

    // Merchant suspended between the two steps: refused, then fine once it is active again.
    const a = await existingAccount();
    const tokenA = await inviteStaff(owner, merchantId, a.email, [s1]);
    const proofA = await codeStep(tokenA);
    await setMerchantStatus(merchantId, 'SUSPENDED');
    const suspended = await acceptExisting(tokenA, proofA.challengeId, proofA.code).expect(403);
    expect(suspended.body.error.code).toBe('MERCHANT_NOT_ACTIVE');
    expect(await prisma.merchantMember.count({ where: { userId: a.userId } })).toBe(0);
    await setMerchantStatus(merchantId, 'ACTIVE');
    expect((await acceptExisting(tokenA, proofA.challengeId, proofA.code)).status).toBe(200);

    // A branch in the scope closed: the invitation no longer holds (new-account path too).
    const tokenClosed = await inviteStaff(owner, merchantId, email('closed'), [s2]);
    await prisma.store.update({ where: { id: s2 }, data: { status: 'CLOSED' } });
    expect((await acceptNew(tokenClosed)).body.error.code).toBe('INVITATION_NOT_VALID');

    // The inviting owner was removed: their pending invitations no longer hold.
    const secondOwnerEmail = email('owner2');
    const ownerToken = await invite(ops, `/api/v1/admin/merchants/${merchantId}/invitations`, {
      email: secondOwnerEmail,
      role: 'OWNER',
    });
    expect((await acceptNew(ownerToken)).status).toBe(200);
    const second = await merchantLogin(secondOwnerEmail).expect(200);
    const secondAuth = await secondFactor(app, secondOwnerEmail, second.body.data);
    const b = await existingAccount();
    const tokenB = await inviteStaff(secondAuth, merchantId, b.email, [s1]);
    const members = await http()
      .get(`/api/v1/merchant/merchants/${merchantId}/members`)
      .set(owner)
      .expect(200);
    const secondMember = (members.body.data as Array<{ id: string; email: string }>).find(
      (m) => m.email === secondOwnerEmail,
    )!;
    await http()
      .delete(`/api/v1/merchant/merchants/${merchantId}/members/${secondMember.id}`)
      .set(owner)
      .expect(200);
    const proofB = await codeStep(tokenB);
    expect((await acceptExisting(tokenB, proofB.challengeId, proofB.code)).body.error.code).toBe(
      'INVITATION_NOT_VALID',
    );
    expect(await prisma.merchantMember.count({ where: { userId: b.userId } })).toBe(0);

    // Platform staff who lost merchants.manage: their invitation no longer holds either.
    const support = await staffSession('OPS_ADMIN');
    const c = await existingAccount();
    const tokenC = await invite(support, `/api/v1/admin/merchants/${merchantId}/invitations`, {
      email: c.email,
      role: 'MANAGER',
      allBranches: true,
    });
    await prisma.userRoleGrant.deleteMany({ where: { userId: support.userId } });
    await prisma.userRoleGrant.create({ data: { userId: support.userId, role: 'SUPPORT' } });
    const proofC = await codeStep(tokenC);
    expect((await acceptExisting(tokenC, proofC.challengeId, proofC.code)).body.error.code).toBe(
      'INVITATION_NOT_VALID',
    );
  });

  it('concurrent acceptances of one invitation: exactly one wins', async () => {
    const { merchantId, s1, owner } = await merchantWithOwner();
    const account = await existingAccount();
    const token = await inviteStaff(owner, merchantId, account.email, [s1]);
    const { challengeId, code } = await codeStep(token);
    const results = await Promise.all(
      Array.from({ length: 5 }, () => acceptExisting(token, challengeId, code)),
    );
    expect(results.filter((r) => r.status === 200)).toHaveLength(1);
    for (const r of results.filter((x) => x.status !== 200)) {
      expect(['INVITATION_NOT_VALID', 'VERIFICATION_FAILED']).toContain(r.body.error.code);
    }
    expect(
      await prisma.merchantMember.count({ where: { userId: account.userId, status: 'ACTIVE' } }),
    ).toBe(1);
  });

  it('a signed-in member accepts another merchant only with a verified email', async () => {
    const first = await merchantWithOwner();
    const other = await merchantWithOwner();
    // The first owner's account was created by invitation, so its email is not verified.
    const token = await invite(
      other.owner,
      `/api/v1/merchant/merchants/${other.merchantId}/invitations`,
      { email: first.ownerEmail, role: 'MANAGER', allBranches: true },
    );
    const refused = await http()
      .post('/api/v1/me/merchant-invitations/accept')
      .set(first.owner)
      .send({ token })
      .expect(422);
    expect(refused.body.error.code).toBe('EMAIL_NOT_VERIFIED');

    // The invitation page proves the mailbox; afterwards the signed-in path works too.
    const { challengeId, code } = await codeStep(token);
    expect((await acceptExisting(token, challengeId, code)).status).toBe(200);
    const third = await merchantWithOwner();
    const token2 = await invite(
      third.owner,
      `/api/v1/merchant/merchants/${third.merchantId}/invitations`,
      { email: first.ownerEmail, role: 'STAFF', allBranches: true },
    );
    await http()
      .post('/api/v1/me/merchant-invitations/accept')
      .set(first.owner)
      .send({ token: token2 })
      .expect(200);
    const mine = await http().get('/api/v1/merchant/memberships').set(first.owner).expect(200);
    expect(
      (mine.body.data as Array<{ merchantId: string }>).map((m) => m.merchantId).sort(),
    ).toEqual([first.merchantId, other.merchantId, third.merchantId].sort());
  });
});
