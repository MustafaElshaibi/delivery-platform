import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';

describe('Communications administration (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  const http = () => request(app.getHttpServer());

  let admin: Auth;
  let ops: Auth;
  const PATH = '/api/v1/admin/communications';

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await prisma.messageProvider.deleteMany();
    const world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
  });
  afterAll(async () => {
    await prisma.messageProvider.deleteMany();
    await app.close();
  });

  it('is closed to anonymous callers', async () => {
    await http().get('/api/v1/admin/communications').expect(401);
    await http().post('/api/v1/admin/communications/providers').send({}).expect(401);
  });

  it('is closed to staff without communications.manage', async () => {
    await http().get(PATH).set(ops).expect(403);
  });

  it('stores credentials encrypted, never returns them, and audits changes', async () => {
    const credentials = { accountSid: 'ACstub', authToken: 'stub-secret-value', from: 'Wassel' };
    const create = (body: object) => http().post(`${PATH}/providers`).set(admin).send(body);
    await create({ code: 'twilio-main', adapter: 'nope' }).expect(400);
    await create({ code: 'twilio-main', adapter: 'twilio', credentials: { a: 'b' } }).expect(400);
    const res = await create({ code: 'twilio-main', adapter: 'twilio' }).expect(201);
    const { id } = res.body.data.providers[0] as { id: string };
    expect(res.body.data.providers[0]).toMatchObject({ enabled: false, hasCredentials: false });
    await create({ code: 'twilio-main', adapter: 'twilio' }).expect(409);

    const update = (body: object) => http().patch(`${PATH}/providers/${id}`).set(admin).send(body);
    const early = await update({ enabled: true }).expect(400);
    expect(early.body.error.code).toBe('CREDENTIALS_REQUIRED');
    const done = await update({ enabled: true, credentials }).expect(200);
    expect(done.body.data.providers[0]).toMatchObject({ enabled: true, hasCredentials: true });
    expect(JSON.stringify(done.body)).not.toContain('stub-secret-value');

    const row = await prisma.messageProvider.findUniqueOrThrow({ where: { id } });
    expect(row.encryptedCredentials).toMatch(/^v1./);
    expect(row.encryptedCredentials).not.toContain('stub-secret-value');
    const audits = await prisma.auditLog.findMany({ where: { resourceId: id } });
    expect(audits.map((a) => a.action).sort()).toEqual([
      'communications.provider_created',
      'communications.provider_updated',
    ]);
    expect(JSON.stringify(audits.map((a) => a.metadata))).not.toContain('stub-secret-value');

    const routes = (body: object) => http().put(`${PATH}/routes`).set(admin).send(body);
    await routes({ channel: 'EMAIL', country: null, providerIds: [id] }).expect(400);
    const set = await routes({ channel: 'SMS', country: 'YE', providerIds: [id] }).expect(200);
    expect(set.body.data.routes).toMatchObject([
      { channel: 'SMS', country: 'YE', priority: 0, providerCode: 'twilio-main' },
    ]);
    const cleared = await routes({ channel: 'SMS', country: 'YE', providerIds: [] }).expect(200);
    expect(cleared.body.data.routes).toEqual([]);
  });

  it('needs a recent proof of identity to change providers or routes (T-AUTH-020)', async () => {
    const stale = await marketplace(app).staff('SUPER_ADMIN');
    const me = await http().get('/api/v1/me').set(stale).expect(200);
    await prisma.userSession.updateMany({
      where: { userId: me.body.data.id as string },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });

    await http().get(PATH).set(stale).expect(200);
    const refused = [
      await http()
        .post(`${PATH}/providers`)
        .set(stale)
        .send({ code: 'twilio-stale', adapter: 'twilio' }),
      await http()
        .patch(`${PATH}/providers/00000000-0000-4000-8000-000000000000`)
        .set(stale)
        .send({ enabled: false }),
      await http()
        .put(`${PATH}/routes`)
        .set(stale)
        .send({ channel: 'SMS', country: 'YE', providerIds: [] }),
    ];
    for (const res of refused) {
      expect(res.status).toBe(403);
      expect(res.body.error.code).toBe('RECENT_AUTH_REQUIRED');
    }
    expect(await prisma.messageProvider.count({ where: { code: 'twilio-stale' } })).toBe(0);
  });
});
