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
import { unusedPhone } from '../helpers/phones.js';
import { SmtpCapture } from '../helpers/smtp-capture.js';

const PASSWORD = 'invitation long passphrase';
const email = (p: string) => `${p}-${randomInt(0, 1e9).toString()}@example.test`;
type Auth = { Authorization: string };

/**
 * T-NOTIFY-004: emails leave through the outbox and the worker over real SMTP (a local capture
 * server), are retried when the server refuses temporarily, and never fail the business change.
 */
describe('Transactional email (real API + PostgreSQL + Redis + worker + SMTP)', () => {
  const smtp = new SmtpCapture();
  let app: INestApplication;
  let worker: TestingModule;
  let prisma: PrismaService;
  let admin: Auth;
  let merchantId: string;
  const http = () => request(app.getHttpServer());

  async function until<T>(read: () => T | undefined | Promise<T | undefined>): Promise<T> {
    const deadline = Date.now() + 25_000;
    for (;;) {
      const value = await read();
      if (value !== undefined) return value;
      if (Date.now() > deadline) throw new Error('Timed out');
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  const mail = (to: string, matching: RegExp = /./) =>
    until(() => smtp.to(to).find((m) => matching.test(m.content)));

  const attempts = (referenceId: string) =>
    prisma.messageDeliveryAttempt.findMany({
      where: { referenceId },
      orderBy: { createdAt: 'asc' },
    });

  const outboxFor = (aggregateId: string) =>
    prisma.outboxMessage.findFirstOrThrow({ where: { aggregateId } });

  async function account(address: string, phone?: string): Promise<string> {
    const user = await prisma.user.create({
      data: {
        email: address,
        phone: phone ?? null,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Mail',
        roles: { create: [{ role: 'CUSTOMER' }] },
      },
    });
    return user.id;
  }

  async function signIn(identifier: string, clientType: string): Promise<Auth> {
    const login = await http()
      .post('/api/v1/auth/login')
      .send({ identifier, password: PASSWORD, clientType })
      .expect(200);
    return { Authorization: `Bearer ${login.body.data.accessToken as string}` };
  }

  const invite = (to: string) =>
    http()
      .post(`/api/v1/admin/merchants/${merchantId}/invitations`)
      .set(admin)
      .send({ email: to, role: 'OWNER' })
      .expect(201);

  beforeAll(async () => {
    const port = await smtp.start();
    process.env['SMTP_URL'] = `smtp://127.0.0.1:${port.toString()}`;
    process.env['EMAIL_FROM'] = 'no-reply@example.test';
    process.env['MERCHANT_WEB_URL'] = 'http://merchant.test';
    process.env['ADMIN_WEB_URL'] = 'http://admin.test/';
    app = await createTestApp();
    worker = await Test.createTestingModule({ imports: [WorkerModule] }).compile();
    prisma = app.get(PrismaService);
    await emptyEventBacklog(prisma);
    await worker.init();
    await prisma.messageProvider.deleteMany();

    const address = email('super');
    await prisma.user.create({
      data: {
        email: address,
        passwordHash: await app.get(PasswordHasher).hash(PASSWORD),
        displayName: 'Super',
        roles: { create: [{ role: 'SUPER_ADMIN' }] },
      },
    });
    admin = await signIn(address, 'ADMIN_WEB');
    const enroll = await http().post('/api/v1/me/mfa/totp/enroll').set(admin).expect(200);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enroll.body.data.secret) });
    await http()
      .post('/api/v1/me/mfa/totp/activate')
      .set(admin)
      .send({ code: totp.generate() })
      .expect(200);

    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({
        code: `mail-${randomInt(0, 1e9).toString()}`,
        name: 'Mail',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    const marketId = market.body.data.id as string;
    const merchant = await http()
      .post('/api/v1/admin/merchants')
      .set(admin)
      .send({ name: 'Mail <Shop>', nameAr: 'متجر البريد', marketId })
      .expect(201);
    merchantId = merchant.body.data.id as string;
  });

  afterAll(async () => {
    await worker.close();
    await app.close();
    await smtp.stop();
  });

  it('emails a merchant invitation; the token is not in clear in the outbox', async () => {
    const to = email('invitee');
    const res = await invite(to);
    const token = res.body.data.token as string;

    const received = await mail(to);
    expect(received.content).toContain(token);
    expect(received.content).toContain(`http://merchant.test/accept-invitation#code=${token}`);
    expect(received.content).toContain('متجر البريد');
    expect(received.content).toContain('Wassel Merchant');
    expect(received.content).toContain('Mail &#60;Shop&#62;');

    const row = await outboxFor(res.body.data.invitationId as string);
    expect(JSON.stringify(row.payload)).not.toContain(token);
    expect(JSON.stringify(row.payload)).not.toContain(to);
    expect((await attempts(row.id)).map((a) => a.outcome)).toEqual(['ACCEPTED']);
  });

  it('retries with backoff after a temporary refusal and sends once', async () => {
    const to = email('retry');
    smtp.refuse(to, 451);
    const res = await invite(to);

    await mail(to);
    const row = await outboxFor(res.body.data.invitationId as string);
    expect((await attempts(row.id)).map((a) => [a.outcome, a.errorClass])).toEqual([
      ['RETRYABLE', 'SMTP_451'],
      ['ACCEPTED', null],
    ]);
    expect(smtp.to(to)).toHaveLength(1);
  });

  it('keeps the invitation when the server refuses it for good, and does not retry', async () => {
    const to = email('refused');
    smtp.refuse(to, 550);
    const res = await invite(to);
    const id = res.body.data.invitationId as string;
    const row = await outboxFor(id);

    await until(async () => (await outboxFor(id)).processedAt ?? undefined);
    expect((await attempts(row.id)).map((a) => a.outcome)).toEqual(['REJECTED']);
    expect(smtp.to(to)).toHaveLength(0);
    const kept = await prisma.merchantInvitation.findUniqueOrThrow({ where: { id } });
    expect(kept.revokedAt).toBeNull();
  });

  it('invites new staff with a link to set a password', async () => {
    const to = email('staff');
    await http()
      .post('/api/v1/admin/staff')
      .set(admin)
      .send({ email: to, displayName: 'New staff', role: 'SUPPORT' })
      .expect(201);

    const received = await mail(to);
    expect(received.content).toContain('http://admin.test/reset-password');
    expect(received.content).toContain('إدارة وصّل');
  });

  it('emails the password reset code (retried) and then a notice', async () => {
    const to = email('reset');
    await account(to);
    smtp.refuse(to, 451);
    const started = await http()
      .post('/api/v1/auth/password-reset/request')
      .send({ identifier: to })
      .expect(202);

    const received = await mail(to, /Your password code/);
    const code = /^(\d{6})\r?$/m.exec(received.content)?.[1];
    expect(code).toBeDefined();
    await http()
      .post('/api/v1/auth/password-reset/confirm')
      .send({ requestId: started.body.data.requestId, code, newPassword: `${PASSWORD} two` })
      .expect(200);
    await mail(to, /Your password was reset/);
  });

  it('tells the former address when the account email changes', async () => {
    const former = email('former');
    const next = email('next');
    const phone = await unusedPhone(prisma);
    await account(former, phone);
    const auth = await signIn(phone, 'CUSTOMER_APP');
    const started = await http()
      .post('/api/v1/me/email/change')
      .set(auth)
      .send({ value: next, currentPassword: PASSWORD })
      .expect(202);

    const code = /^(\d{6})\r?$/m.exec((await mail(next)).content)?.[1];
    const challengeId = Object.values(started.body.data as Record<string, string>)[0] ?? '';
    await http()
      .post(`/api/v1/me/verifications/${challengeId}/confirm`)
      .set(auth)
      .send({ code })
      .expect(200);

    await mail(former, /Your account email was changed/);
    const notice = await prisma.outboxMessage.findFirstOrThrow({
      where: {
        eventType: 'identity.account_notice',
        payload: { path: ['notice'], equals: 'EMAIL_CHANGED' },
      },
      orderBy: { createdAt: 'desc' },
    });
    expect(JSON.stringify(notice.payload)).not.toContain(former);
  });

  it('tells the old phone by SMS, and the account email, when the phone changes', async () => {
    const address = email('mover');
    const former = await unusedPhone(prisma);
    const next = await unusedPhone(prisma);
    const userId = await account(address, former);
    const auth = await signIn(former, 'CUSTOMER_APP');
    const started = await http()
      .post('/api/v1/me/phone/change')
      .set(auth)
      .send({ value: next, currentPassword: PASSWORD })
      .expect(202);
    const challengeId = started.body.data.challengeId as string;
    const redis = app.get(RedisService);
    await redis.ping();
    const code = await until(
      async () => (await redis.client.get(devOtpKey(challengeId))) ?? undefined,
    );
    await http()
      .post(`/api/v1/me/verifications/${challengeId}/confirm`)
      .set(auth)
      .send({ code })
      .expect(200);

    const sms = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId: userId, eventType: 'identity.account_sms_notice' },
    });
    const sent = await until(async () => {
      const rows = await attempts(sms.id);
      return rows.length ? rows : undefined;
    });
    expect(sent.map((a) => [a.channel, a.outcome])).toEqual([['SMS', 'ACCEPTED']]);
    for (const secret of [former, next]) expect(JSON.stringify(sms.payload)).not.toContain(secret);

    const received = await mail(address, /Your account phone number was changed/);
    for (const secret of [next, code!]) expect(received.content).not.toContain(secret);
    const note = await until(
      async () =>
        (await prisma.notification.findFirst({
          where: { userId, type: 'ACCOUNT_CONTACT_CHANGED' },
        })) ?? undefined,
    );
    expect([note.app, note.data]).toEqual(['CUSTOMER_APP', {}]);
  });

  it('changes the phone also when no SMS provider can send, and keeps the in-app notice', async () => {
    const former = await unusedPhone(prisma);
    const userId = await account(email('nosms'), former);
    const auth = await signIn(former, 'CUSTOMER_APP');
    const next = await unusedPhone(prisma);
    const started = await http()
      .post('/api/v1/me/phone/change')
      .set(auth)
      .send({ value: next, currentPassword: PASSWORD })
      .expect(202);
    const challengeId = started.body.data.challengeId as string;
    const redis = app.get(RedisService);
    await redis.ping();
    const code = await until(
      async () => (await redis.client.get(devOtpKey(challengeId))) ?? undefined,
    );
    // A configured but disabled route: no provider can take a text now.
    const provider = await prisma.messageProvider.create({
      data: { code: `off-${randomInt(0, 1e9).toString()}`, adapter: 'dev' },
    });
    await prisma.messageRoute.create({
      data: { channel: 'SMS', providerId: provider.id, priority: 0 },
    });
    try {
      await http()
        .post(`/api/v1/me/verifications/${challengeId}/confirm`)
        .set(auth)
        .send({ code })
        .expect(200);
      await until(
        async () =>
          (await prisma.notification.findFirst({
            where: { userId, type: 'ACCOUNT_CONTACT_CHANGED' },
          })) ?? undefined,
      );
      const user = await prisma.user.findUniqueOrThrow({ where: { id: userId } });
      expect(user.phone).toBe(next);
    } finally {
      await prisma.messageProvider.deleteMany({ where: { id: provider.id } });
    }
  });
});
