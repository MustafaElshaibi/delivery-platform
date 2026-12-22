import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import { dispatchIntegrationEvent } from '../../src/platform/messaging/integration-events.consumer.js';
import { ProcessedMessages } from '../../src/platform/messaging/processed-messages.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { DeviceTokenRevoker } from '../../src/modules/notifications/application/device-token-revoker.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';

/**
 * T-SEC-004 against the real API and PostgreSQL: taking a role away ends the sessions of the
 * application that role opened, and only those.
 */
describe('Role revocation ends the application’s sessions (real API + PostgreSQL)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let world: ReturnType<typeof marketplace>;
  let ops: Auth;
  let cityId: string;

  const http = () => world.http();

  beforeAll(async () => {
    app = await createTestApp();
    prisma = app.get(PrismaService);
    await app.get(RedisService).ping();
    world = marketplace(app);
    ops = await world.staff('OPS_ADMIN');
    cityId = (await world.geography(ops)).cityId;
  });

  afterAll(async () => {
    await app.close();
  });

  const login = (identifier: string, clientType: string) =>
    http().post('/api/v1/auth/login').send({ identifier, password: PASSWORD, clientType });

  async function signIn(identifier: string, clientType: string) {
    const res = await login(identifier, clientType).expect(200);
    return {
      auth: { Authorization: `Bearer ${res.body.data.accessToken as string}` },
      refreshToken: res.body.data.refreshToken as string,
      sessionId: res.body.data.sessionId as string,
    };
  }

  const refresh = (refreshToken: string) =>
    http().post('/api/v1/auth/refresh').send({ refreshToken });

  const revoke = async (userId: string, role: string) =>
    http()
      .delete(`/api/v1/admin/users/${userId}/roles/${role}`)
      .set(await world.superAdmin())
      .expect(200);

  const registerDevice = (auth: Auth, token: string) =>
    http()
      .post('/api/v1/me/device-tokens')
      .set(auth)
      .set('Idempotency-Key', randomUUID())
      .send({ token, platform: 'ANDROID', locale: 'en' });

  /** What an application uses once signed in: status codes, in this order. */
  async function uses(auth: Auth): Promise<number[]> {
    const calls = [
      http().get('/api/v1/support/tickets').set(auth),
      http()
        .post('/api/v1/support/tickets')
        .set(auth)
        .set('Idempotency-Key', `k-${randomUUID()}`)
        .send({ category: 'OTHER', subject: 'A question', body: 'How does this work?' }),
      http().get('/api/v1/me/notifications').set(auth),
      http().get('/api/v1/me/device-tokens').set(auth),
      registerDevice(auth, `fcm-${randomUUID().replaceAll('-', '')}`),
      http().post('/api/v1/realtime/tickets').set(auth),
    ];
    const statuses: number[] = [];
    for (const call of calls) statuses.push((await call).status);
    return statuses;
  }
  const WORKS = [200, 201, 200, 200, 200, 201];
  const ENDED = [401, 401, 401, 401, 401, 401];

  /** A courier who is also a customer, signed in to both apps with a push token on each. */
  async function courierCustomer() {
    const courier = await world.courier(ops, cityId);
    const courierApp = await signIn(courier.phone, 'COURIER_APP');
    const customerApp = await signIn(courier.phone, 'CUSTOMER_APP');
    const tokens = { courier: `fcm-${randomUUID()}`, customer: `fcm-${randomUUID()}` };
    await registerDevice(courierApp.auth, tokens.courier).expect(200);
    await registerDevice(customerApp.auth, tokens.customer).expect(200);
    return { ...courier, courierApp, customerApp, tokens };
  }

  const sessionsOf = (userId: string) =>
    prisma.userSession.findMany({
      where: { userId },
      select: { clientType: true, revokedReason: true },
    });

  const revocationEvents = (userId: string) =>
    prisma.outboxMessage.findMany({
      where: { eventType: 'identity.sessions_revoked', aggregateId: userId },
      orderBy: { createdAt: 'asc' },
    });

  it('losing COURIER closes the courier app and leaves the customer app signed in', async () => {
    const c = await courierCustomer();
    expect(await uses(c.courierApp.auth)).toEqual(WORKS);

    await revoke(c.userId, 'COURIER');

    expect(await uses(c.courierApp.auth)).toEqual(ENDED);
    await refresh(c.courierApp.refreshToken).expect(401);
    expect((await login(c.phone, 'COURIER_APP')).body.error.code).toBe('CLIENT_NOT_ALLOWED');

    expect(await uses(c.customerApp.auth)).toEqual(WORKS);
    await refresh(c.customerApp.refreshToken).expect(200);

    // Every courier-app session, including the one the helper opened, and no other.
    const sessions = await sessionsOf(c.userId);
    for (const s of sessions) {
      expect([s.clientType, s.revokedReason]).toEqual([
        s.clientType,
        s.clientType === 'COURIER_APP' ? 'ROLE_REVOKED' : null,
      ]);
    }
    const audit = await prisma.auditLog.findFirstOrThrow({
      where: { action: 'auth.sessions_revoked', resourceId: c.userId },
    });
    expect(audit.metadata).toMatchObject({ reason: 'ROLE_REVOKED', count: 2 });
  });

  it('the push tokens and sockets of the ended sessions go through the usual event', async () => {
    const c = await courierCustomer();
    await revoke(c.userId, 'COURIER');

    const events = await revocationEvents(c.userId);
    expect(events).toHaveLength(1);
    const event = events[0]!;
    const payload = event.payload as { sessionIds: string[] };
    expect(payload.sessionIds).toContain(c.courierApp.sessionId);
    expect(payload.sessionIds).not.toContain(c.customerApp.sessionId);

    const registry = new EventHandlerRegistry();
    new DeviceTokenRevoker(registry).onModuleInit();
    await dispatchIntegrationEvent(
      {
        messageId: event.id,
        eventType: event.eventType,
        aggregateType: event.aggregateType,
        aggregateId: event.aggregateId,
        aggregateVersion: null,
        payload,
        headers: {},
        occurredAt: event.createdAt.toISOString(),
      },
      registry,
      new ProcessedMessages(prisma),
    );
    const row = (token: string) => prisma.deviceToken.findUniqueOrThrow({ where: { token } });
    expect(await row(c.tokens.courier)).toMatchObject({ revokedReason: 'SESSION_ENDED' });
    expect((await row(c.tokens.customer)).revokedAt).toBeNull();

    // Revoking a role the account no longer has changes nothing.
    await revoke(c.userId, 'COURIER');
    expect(await revocationEvents(c.userId)).toHaveLength(1);
  });

  it('losing CUSTOMER leaves the courier app signed in', async () => {
    const c = await courierCustomer();
    await revoke(c.userId, 'CUSTOMER');
    expect(await uses(c.customerApp.auth)).toEqual(ENDED);
    await refresh(c.customerApp.refreshToken).expect(401);
    expect(await uses(c.courierApp.auth)).toEqual(WORKS);
    await refresh(c.courierApp.refreshToken).expect(200);
  });

  it('staff keep the console while another platform role remains, and lose it with the last', async () => {
    const auth = await world.staff('SUPPORT');
    const me = (await http().get('/api/v1/me').set(auth).expect(200)).body.data as { id: string };
    await prisma.userRoleGrant.create({ data: { userId: me.id, role: 'FINANCE' } });

    await revoke(me.id, 'SUPPORT');
    await http().get('/api/v1/me').set(auth).expect(200);
    await http().get('/api/v1/admin/delivery-incidents').set(auth).expect(403);

    await revoke(me.id, 'FINANCE');
    await http().get('/api/v1/me').set(auth).expect(401);
  });

  it('refresh refuses a session whose role went without ending it', async () => {
    const c = await courierCustomer();
    // Behind the application’s back: no session is revoked.
    await prisma.userRoleGrant.delete({
      where: { userId_role: { userId: c.userId, role: 'COURIER' } },
    });
    const refused = await refresh(c.courierApp.refreshToken);
    expect([refused.status, refused.body.error.code]).toEqual([401, 'SESSION_EXPIRED']);
    await refresh(c.customerApp.refreshToken).expect(200);
  });

  it('a sign-in that overlaps the revocation leaves no session behind', async () => {
    const courier = await world.courier(ops, cityId);
    const before = await prisma.userSession.count({ where: { userId: courier.userId } });
    let attempt!: Promise<{ status: number; body: { error?: { code: string } } }>;
    // Holds the account as a revocation does, so the login reads the roles before the commit.
    await prisma.$transaction(
      async (tx) => {
        await tx.$queryRaw`SELECT 1 FROM users WHERE id = ${courier.userId}::uuid FOR NO KEY UPDATE`;
        await tx.userRoleGrant.delete({
          where: { userId_role: { userId: courier.userId, role: 'COURIER' } },
        });
        attempt = login(courier.phone, 'COURIER_APP').then((res) => res);
        await new Promise((resolve) => setTimeout(resolve, 1_000));
      },
      { timeout: 10_000 },
    );
    const res = await attempt;
    expect([res.status, res.body.error?.code]).toEqual([403, 'CLIENT_NOT_ALLOWED']);
    expect(await prisma.userSession.count({ where: { userId: courier.userId } })).toBe(before);
  });
});
