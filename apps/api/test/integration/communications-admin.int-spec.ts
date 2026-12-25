import type { INestApplication } from '@nestjs/common';
import { randomBytes, randomUUID } from 'node:crypto';
import request from 'supertest';
import { encryptSecret } from '../../src/common/security/secret-box.js';
import { APP_ENV } from '../../src/config/config.module.js';
import type { AppEnv } from '../../src/config/env.js';
import { devOtpKey } from '../../src/modules/communications/infrastructure/dev.adapter.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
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
    await prisma.messageOperator.deleteMany();
    const world = marketplace(app);
    admin = await world.superAdmin();
    ops = await world.staff('OPS_ADMIN');
  });
  afterAll(async () => {
    await prisma.messageProvider.deleteMany();
    await prisma.messageOperator.deleteMany();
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
    expect(row.encryptedCredentials).toMatch(/^v2\./);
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

  const addProvider = async (code: string) => {
    const res = await http()
      .post(`${PATH}/providers`)
      .set(admin)
      .send({ code, adapter: 'dev' })
      .expect(201);
    const providers = res.body.data.providers as Array<{ id: string; code: string }>;
    return providers.find((p) => p.code === code)?.id as string;
  };

  it('replaces unreadable saved credentials with all fields, never with some of them', async () => {
    const { id } = await prisma.messageProvider.findUniqueOrThrow({
      where: { code: 'twilio-main' },
    });
    const lost = encryptSecret(
      {
        purpose: 'communication-credentials',
        current: randomBytes(32).toString('base64'),
        previous: [],
      },
      '{}',
    );
    await prisma.messageProvider.update({ where: { id }, data: { encryptedCredentials: lost } });
    const update = (credentials: Record<string, string>) =>
      http().patch(`${PATH}/providers/${id}`).set(admin).send({ credentials });

    const partial = await update({ authToken: 'entered-again' }).expect(400);
    expect(partial.body.error.code).toBe('INVALID_CREDENTIALS');
    const stored = await prisma.messageProvider.findUniqueOrThrow({ where: { id } });
    expect(stored.encryptedCredentials).toBe(lost);

    await update({ accountSid: 'ACstub', authToken: 'entered-again', from: 'Wassel' }).expect(200);
    const replaced = await prisma.messageProvider.findUniqueOrThrow({ where: { id } });
    expect(replaced.encryptedCredentials).not.toBe(lost);
  });

  it('saves SMTP settings only for a host and port the operator listed (ASVS 1.3.6)', async () => {
    const env = app.get<AppEnv>(APP_ENV);
    const before = env.SMTP_ALLOWED_HOSTS;
    env.SMTP_ALLOWED_HOSTS = ['smtp.example.com'];
    try {
      const code = `mail-${randomUUID().slice(0, 8)}`;
      const credentials = (host: string, port: string) => ({
        host,
        port,
        username: 'mailer',
        password: 'not-a-real-password',
        from: 'mail@example.com',
      });
      const create = (host: string, port: string) =>
        http()
          .post('/api/v1/admin/communications/providers')
          .set(admin)
          .send({ code, adapter: 'smtp', credentials: credentials(host, port) });

      const internal = await create('127.0.0.1', '587').expect(400);
      expect(internal.body.error.code).toBe('SMTP_HOST_NOT_ALLOWED');
      const port = await create('smtp.example.com', '6379').expect(400);
      expect(port.body.error.code).toBe('SMTP_PORT_NOT_ALLOWED');
      await expect(prisma.messageProvider.count({ where: { code } })).resolves.toBe(0);

      const made = await create('smtp.example.com', '587').expect(201);
      const id = made.body.data.providers.find((p: { code: string }) => p.code === code).id;
      const changed = await http()
        .patch(`/api/v1/admin/communications/providers/${id}`)
        .set(admin)
        .send({ credentials: credentials('postgres', '5432') })
        .expect(400);
      expect(changed.body.error.code).toBe('SMTP_HOST_NOT_ALLOWED');
    } finally {
      env.SMTP_ALLOWED_HOSTS = before;
    }
  });

  it('keeps operator, market and country chains apart', async () => {
    const id = await addProvider('dev-scopes');
    const operators = (body: object) => http().post(`${PATH}/operators`).set(admin).send(body);
    const made = await operators({ country: 'YE', code: 'op-a', prefixes: ['77'] }).expect(201);
    const operatorId = made.body.data.operators[0].id as string;
    await operators({ country: 'YE', code: 'op-b', prefixes: ['77'] }).expect(409);
    await operators({ country: 'YE', code: 'op-b', prefixes: ['7x'] }).expect(400);
    const market = await http()
      .post('/api/v1/admin/geo/markets')
      .set(admin)
      .send({
        code: `comm-${randomUUID().slice(0, 8)}`,
        name: 'Comm',
        currencyCode: 'YER',
        countryCode: 'YE',
        cashRoundingMinor: '100',
      })
      .expect(201);
    const marketId = market.body.data.id as string;

    const put = (body: object) =>
      http()
        .put(`${PATH}/routes`)
        .set(admin)
        .send({ channel: 'SMS', country: null, providerIds: [id], ...body });
    await put({ country: 'YE', operatorId }).expect(400);
    await put({ channel: 'EMAIL', operatorId }).expect(400);
    await put({ operatorId: randomUUID() }).expect(404);
    await put({ marketId: randomUUID() }).expect(404);
    await put({ operatorId }).expect(200);
    await put({ marketId }).expect(200);
    await put({ country: 'YE' }).expect(200);
    const all = await put({}).expect(200);
    expect(all.body.data.routes).toHaveLength(4);
    // Replacing one chain leaves the others.
    const without = await put({ country: 'YE', providerIds: [] }).expect(200);
    expect(without.body.data.routes).toHaveLength(3);
    await expect(
      prisma.messageRoute.create({
        data: { providerId: id, channel: 'SMS', country: 'SA', operatorId, priority: 0 },
      }),
    ).rejects.toThrow(/message_routes_scope_check/);
    await expect(
      prisma.messageRoute.create({
        data: { providerId: id, channel: 'SMS', operatorId, priority: 1 },
      }),
    ).rejects.toThrow(/unique|message_routes_scope_key/i);

    const gone = await http().delete(`${PATH}/operators/${operatorId}`).set(admin).expect(200);
    expect(gone.body.data.routes).toHaveLength(2);
    await prisma.messageProvider.delete({ where: { id } });
  });

  it('puts an SMS provider before any WhatsApp one in a phone chain (D-065)', async () => {
    const sms = await addProvider('dev-sms-first');
    const made = await http()
      .post(`${PATH}/providers`)
      .set(admin)
      .send({ code: 'wa-after', adapter: 'whatsapp' })
      .expect(201);
    const wa = (made.body.data.providers as Array<{ id: string; code: string }>).find(
      (p) => p.code === 'wa-after',
    )!.id;
    const put = (providerIds: string[], country: string | null = 'YE') =>
      http().put(`${PATH}/routes`).set(admin).send({ channel: 'SMS', country, providerIds });
    const stored = () =>
      prisma.messageRoute.findMany({ where: { country: 'YE' }, orderBy: { priority: 'asc' } });

    await put([sms, wa]).expect(200);
    for (const chain of [[wa], [wa, sms]]) {
      const refused = await put(chain).expect(400);
      expect(refused.body.error.code).toBe('SMS_FIRST_REQUIRED');
    }
    // A refusal leaves the chain as it was, and no audit entry.
    expect((await stored()).map((r) => r.providerId)).toEqual([sms, wa]);
    await put([wa], null).expect(400);
    await put([]).expect(200);
    expect(await stored()).toEqual([]);

    // A chain stored before the rule stays, and can be replaced.
    await prisma.messageRoute.create({
      data: { providerId: wa, channel: 'SMS', country: 'YE', priority: 0 },
    });
    await http().get(PATH).set(admin).expect(200);
    await put([sms, wa]).expect(200);
    await put([]).expect(200);
    await prisma.messageProvider.deleteMany({ where: { id: { in: [sms, wa] } } });
  });

  it('reports health and latency from the recorded attempts', async () => {
    // Attempts outlive providers, so each run needs its own name.
    const name = `dev-health-${randomUUID().slice(0, 8)}`;
    await addProvider(name);
    const health = async () => {
      const res = await http().get(PATH).set(admin).expect(200);
      const providers = res.body.data.providers as Array<{ code: string; health: object }>;
      return providers.find((p) => p.code === name)?.health;
    };
    const before = (await health()) as { attempts: number };
    expect(before.attempts).toBe(0);
    const attempt = (outcome: 'ACCEPTED' | 'REJECTED', latencyMs: number, ageMs: number) =>
      prisma.messageDeliveryAttempt.create({
        data: {
          referenceId: randomUUID(),
          channel: 'SMS',
          providerCode: name,
          adapter: 'dev',
          outcome,
          errorClass: outcome === 'REJECTED' ? 'HTTP_400' : null,
          latencyMs,
          createdAt: new Date(Date.now() - ageMs),
        },
      });
    await attempt('REJECTED', 300, 2000);
    await attempt('ACCEPTED', 100, 1000);
    await attempt('REJECTED', 900, 48 * 3600_000); // outside the window
    expect(await health()).toMatchObject({
      status: 'DEGRADED',
      attempts: 2,
      accepted: 1,
      rejected: 1,
      latencyP50Ms: 100,
      latencyP95Ms: 300,
      lastErrorClass: 'HTTP_400',
    });
    await prisma.messageProvider.deleteMany({ where: { code: name } });
  });

  it('sends a limited, audited test message without keeping the number or code', async () => {
    const providerId = await addProvider('dev-test-send');
    const phone = '+967771234567';
    const send = (auth: Auth | undefined, body: object = { providerId, phone }) => {
      const req = http().post(`${PATH}/test-send`).send(body);
      return auth ? req.set(auth) : req;
    };
    await send(undefined).expect(401);
    await send(ops).expect(403);
    const stale = await marketplace(app).staff('SUPER_ADMIN');
    const me = await http().get('/api/v1/me').set(stale).expect(200);
    await prisma.userSession.updateMany({
      where: { userId: me.body.data.id as string },
      data: { recentAuthAt: new Date(Date.now() - 24 * 3600_000) },
    });
    const refused = await send(stale).expect(403);
    expect(refused.body.error.code).toBe('RECENT_AUTH_REQUIRED');

    const sender = await marketplace(app).staff('SUPER_ADMIN');
    await send(sender, { providerId, phone: '+9677' }).expect(400);
    await send(sender, { providerId: randomUUID(), phone }).expect(404);
    const sent = await send(sender).expect(200);
    expect(sent.body.data).toMatchObject({ outcome: 'ACCEPTED', errorClass: null });

    const [audit] = await prisma.auditLog.findMany({
      where: { action: 'communications.test_send', resourceId: providerId },
    });
    const { referenceId } = audit?.metadata as { referenceId: string };
    const redis = app.get(RedisService);
    const code = (await redis.client.get(devOtpKey(referenceId))) as string;
    expect(code).toMatch(/^[0-9]{6}$/);
    const attempt = await prisma.messageDeliveryAttempt.findFirstOrThrow({
      where: { referenceId },
    });
    const kept = JSON.stringify([audit?.metadata, attempt, sent.body]);
    expect(kept).not.toContain('771234567');
    expect(kept).not.toContain(code);

    // Five an hour per administrator, even when requested at once.
    const burst = await Promise.all(Array.from({ length: 6 }, () => send(sender)));
    expect(burst.map((r) => r.status).sort()).toEqual([200, 200, 200, 200, 429, 429]);
    await prisma.messageProvider.delete({ where: { id: providerId } });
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
