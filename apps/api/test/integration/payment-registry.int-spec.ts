import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import request from 'supertest';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

describe('Payment provider registry (real API and PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let admin: Auth;
  let support: Auth;
  const path = '/api/v1/admin/payment-providers';
  const http = () => request(app.getHttpServer());
  /** Payment attempts keep their provider config for life: those rows are retired, not deleted. */
  const resetProviders = async () => {
    await prisma.paymentProviderRoute.deleteMany();
    await prisma.paymentProviderConfig.deleteMany({
      where: { attempts: { none: {} }, webhookEvents: { none: {} } },
    });
    const kept = await prisma.paymentProviderConfig.findMany({ select: { id: true } });
    for (const c of kept) {
      await prisma.paymentProviderConfig.update({
        where: { id: c.id },
        data: { providerKey: `retired-${c.id}`, enabled: false },
      });
    }
  };
  beforeAll(async () => {
    process.env.PAYMENT_PROVIDER = 'fake-sandbox';
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await resetProviders();
    const world = marketplace(app);
    admin = await world.superAdmin();
    support = await world.staff('SUPPORT');
  });
  afterAll(async () => {
    await resetProviders();
    await app.close();
    delete process.env.PAYMENT_PROVIDER;
  });
  it('denies anonymous and unauthorized sessions', async () => {
    await http().get(path).expect(401);
    await http().get(path).set(support).expect(403);
    await http()
      .post(path)
      .set(support)
      .send({ providerKey: 'fake-sandbox', mode: 'SANDBOX' })
      .expect(403);
  });
  it('requires step-up, hides credentials, audits changes and tests the fake', async () => {
    const overview = await http().get(path).set(admin).expect(200);
    expect(overview.body.data.adapters).toEqual(
      expect.arrayContaining([expect.objectContaining({ key: 'fake-sandbox' })]),
    );
    const create = () =>
      http().post(path).set(admin).send({ providerKey: 'fake-sandbox', mode: 'SANDBOX' });
    const userId = (
      await prisma.user.findFirstOrThrow({
        where: { roles: { some: { role: 'SUPER_ADMIN' } } },
        orderBy: { createdAt: 'desc' },
      })
    ).id;
    await prisma.userSession.updateMany({
      where: { userId },
      data: { recentAuthAt: new Date(Date.now() - 86_400_000) },
    });
    expect((await create()).body.error.code).toBe('RECENT_AUTH_REQUIRED');
    await prisma.userSession.updateMany({ where: { userId }, data: { recentAuthAt: new Date() } });
    const made = await create().expect(201);
    expect((await create().expect(409)).body.error.code).toBe('PAYMENT_PROVIDER_EXISTS');
    const p = made.body.data.providers[0] as { id: string; hasCredentials: boolean };
    expect(p.hasCredentials).toBe(false);
    expect(JSON.stringify(made.body)).not.toContain('encryptedCredentials');
    const secret = 'payment-test-secret';
    const updated = await http()
      .patch(`${path}/${p.id}`)
      .set(admin)
      .send({ credentials: { secret } })
      .expect(200);
    expect(updated.body.data.providers[0].hasCredentials).toBe(true);
    expect(updated.body.data.providers[0].enabled).toBe(false);
    const enabled = await http()
      .patch(`${path}/${p.id}`)
      .set(admin)
      .send({ enabled: true })
      .expect(200);
    expect(enabled.body.data.providers[0].enabled).toBe(true);
    expect(JSON.stringify(updated.body)).not.toContain(secret);
    expect(JSON.stringify(updated.body)).not.toContain('encryptedCredentials');
    const read = await http().get(path).set(admin).expect(200);
    expect(JSON.stringify(read.body)).not.toContain(secret);
    expect(JSON.stringify(read.body)).not.toContain('encryptedCredentials');
    const stored = await prisma.paymentProviderConfig.findUniqueOrThrow({ where: { id: p.id } });
    expect(stored.encryptedCredentials).toMatch(/^v2\./);
    expect(stored.encryptedCredentials).not.toContain(secret);
    const test = await http().post(`${path}/${p.id}/test-connection`).set(admin).expect(200);
    expect(test.body.data.status).toBe('HEALTHY');
    const audits = await prisma.auditLog.findMany({ where: { resourceId: p.id } });
    expect(audits.map((a) => a.action)).toEqual(
      expect.arrayContaining([
        'payments.provider_created',
        'payments.provider_updated',
        'payments.test_connection',
      ]),
    );
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain(secret);
    expect(JSON.stringify(test.body)).not.toContain(secret);
    for (let attempt = 0; attempt < 4; attempt += 1) {
      await http().post(`${path}/${p.id}/test-connection`).set(admin).expect(200);
    }
    const limited = await http().post(`${path}/${p.id}/test-connection`).set(admin).expect(429);
    expect(limited.body.error.code).toBe('PAYMENT_TEST_LIMIT');
    await prisma.userSession.updateMany({
      where: { userId },
      data: { recentAuthAt: new Date(Date.now() - 86_400_000) },
    });
    await http().patch(`${path}/${p.id}`).set(admin).send({ enabled: false }).expect(403);
    await http()
      .put(`${path}/routes`)
      .set(admin)
      .send({ method: 'CARD', country: null, marketId: null, currency: null, providerIds: [] })
      .expect(403);
    await prisma.userSession.updateMany({ where: { userId }, data: { recentAuthAt: new Date() } });
  });
  it('rejects production fake in the service and in the database', async () => {
    await http()
      .post(path)
      .set(admin)
      .send({ providerKey: 'fake-sandbox', mode: 'PRODUCTION' })
      .expect(400);
    await expect(
      prisma.paymentProviderConfig.create({
        data: { id: randomUUID(), providerKey: 'fake-sandbox', mode: 'PRODUCTION' },
      }),
    ).rejects.toThrow(/payment_provider_fake_check/);
  });
  it('serializes concurrent route replacements', async () => {
    const p = await prisma.paymentProviderConfig.findFirstOrThrow({
      where: { providerKey: 'fake-sandbox' },
    });
    const body = {
      method: 'CARD',
      country: 'YE',
      marketId: null,
      currency: 'YER',
      providerIds: [p.id],
    };
    const send = (providerIds: string[]) =>
      http()
        .put(`${path}/routes`)
        .set(admin)
        .send({ ...body, providerIds });
    const results = await Promise.all([send([p.id]), send([])]);
    expect(results.map((r) => r.status)).toEqual([200, 200]);
    const rows = await prisma.paymentProviderRoute.findMany({
      where: { method: 'CARD', country: 'YE', currency: 'YER' },
    });
    expect(rows.length).toBeLessThanOrEqual(1);
    const audits = await prisma.auditLog.findMany({
      where: { action: 'payments.routes_replaced' },
    });
    expect(audits.length).toBeGreaterThanOrEqual(2);
  });
});
