import type { INestApplication } from '@nestjs/common';
import type { AddressInfo } from 'node:net';
import { io, type Socket } from 'socket.io-client';
import { parseEnv } from '../../src/config/env.js';
import { EventHandlerRegistry } from '../../src/platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../src/platform/messaging/outbox.types.js';
import { PrismaService } from '../../src/platform/database/prisma.service.js';
import { REALTIME_PATH } from '../../src/platform/realtime/redis-io.adapter.js';
import { RedisService } from '../../src/platform/redis/redis.service.js';
import { RealtimeGateway } from '../../src/modules/realtime/presentation/realtime.gateway.js';
import { RealtimeFanout } from '../../src/modules/realtime/application/realtime-fanout.js';
import { MAX_SOCKETS_PER_USER } from '../../src/modules/realtime/presentation/realtime.gateway.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace } from '../helpers/marketplace.js';
import { ordering } from '../helpers/ordering.js';

const tokenOf = (auth: Auth) => auth.Authorization.slice('Bearer '.length);

/**
 * T-RT-001/002 (docs/realtime-events.md, ADR-0014) against the real API, PostgreSQL and Redis:
 * the gateway authenticates and assigns rooms; the worker fan-out turns real outbox rows into
 * socket events through the Redis emitter and this server's Redis adapter.
 */
describe('Realtime (real API + PostgreSQL + Redis)', () => {
  let app: INestApplication;
  let prisma: PrismaService;
  let fanout: RealtimeFanout;
  let url: string;
  let world: ReturnType<typeof marketplace>;
  let orders: ReturnType<typeof ordering>;
  let ops: Auth;
  const sockets: Socket[] = [];

  /** Connects and resolves on `ready`, or rejects with the refusal code. */
  function connect(auth: Record<string, string>): Promise<Socket> {
    const socket = io(url, {
      path: REALTIME_PATH,
      auth,
      transports: ['websocket'],
      reconnection: false,
      forceNew: true,
    });
    sockets.push(socket);
    return new Promise((resolve, reject) => {
      socket.once('ready', () => resolve(socket));
      socket.once('connect_error', (e: Error & { data?: { code?: string } }) =>
        reject(new Error(e.data?.code ?? e.message)),
      );
    });
  }

  function next<T = Record<string, unknown>>(socket: Socket, event: string, ms = 3000): Promise<T> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error(`no ${event} within ${ms} ms`)), ms);
      socket.once(event, (payload: T) => {
        clearTimeout(timer);
        resolve(payload);
      });
    });
  }

  /** Collects every `event` a socket receives, to show what it did NOT get. */
  function collect(socket: Socket, event: string): unknown[] {
    const got: unknown[] = [];
    socket.on(event, (p: unknown) => got.push(p));
    return got;
  }

  const settle = (ms = 300) => new Promise((r) => setTimeout(r, ms));

  /** The outbox row of an order event, as the worker would receive it. */
  async function outboxJob(aggregateId: string, eventType: string): Promise<IntegrationEventJob> {
    const row = await prisma.outboxMessage.findFirstOrThrow({
      where: { aggregateId, eventType },
      orderBy: { createdAt: 'desc' },
    });
    return {
      messageId: row.id,
      eventType: row.eventType,
      aggregateType: row.aggregateType,
      aggregateId: row.aggregateId,
      aggregateVersion: row.aggregateVersion?.toString() ?? null,
      payload: row.payload as Record<string, unknown>,
      headers: {},
      occurredAt: row.createdAt.toISOString(),
    };
  }

  beforeAll(async () => {
    app = await createTestApp();
    await app.listen(0, '127.0.0.1');
    url = `http://127.0.0.1:${(app.getHttpServer().address() as AddressInfo).port}`;
    prisma = app.get(PrismaService);
    const redis = app.get(RedisService);
    await redis.ping();
    const keys = await redis.client.keys('rl:*');
    if (keys.length) await redis.client.del(...keys);
    fanout = new RealtimeFanout(
      new EventHandlerRegistry(),
      new OrderParties(prisma),
      parseEnv(process.env),
    );
    world = marketplace(app);
    orders = ordering(world);
    ops = await world.staff('OPS_ADMIN');
  });

  afterEach(() => {
    for (const s of sockets.splice(0)) s.disconnect();
  });

  afterAll(async () => {
    await fanout.beforeApplicationShutdown();
    await app.close();
  });

  describe('connecting', () => {
    it('an access token connects; no credentials or a bad token is refused', async () => {
      const c = await world.customer();
      await expect(connect({ token: tokenOf(c.auth) })).resolves.toBeDefined();
      await expect(connect({})).rejects.toThrow('UNAUTHENTICATED');
      await expect(connect({ token: 'not-a-jwt' })).rejects.toThrow('UNAUTHENTICATED');
    });

    it('a ticket connects once; a reused or unknown ticket is refused', async () => {
      const c = await world.customer();
      const t = await world.http().post('/api/v1/realtime/tickets').set(c.auth).expect(201);
      expect(t.body.data).toMatchObject({ expiresIn: 30, path: REALTIME_PATH });

      await expect(connect({ ticket: t.body.data.ticket })).resolves.toBeDefined();
      await expect(connect({ ticket: t.body.data.ticket })).rejects.toThrow('UNAUTHENTICATED');
      await expect(connect({ ticket: 'x'.repeat(43) })).rejects.toThrow('UNAUTHENTICATED');
    });

    it('a ticket needs a signed-in session', async () => {
      await world.http().post('/api/v1/realtime/tickets').expect(401);
    });

    it(`at most ${MAX_SOCKETS_PER_USER} sockets per account`, async () => {
      const c = await world.customer();
      for (let i = 0; i < MAX_SOCKETS_PER_USER; i++) await connect({ token: tokenOf(c.auth) });
      await expect(connect({ token: tokenOf(c.auth) })).rejects.toThrow('TOO_MANY_CONNECTIONS');
    });

    it('a signed-out session cannot connect', async () => {
      const c = await world.customer();
      await world.http().post('/api/v1/auth/logout').set(c.auth).expect(200);
      await expect(connect({ token: tokenOf(c.auth) })).rejects.toThrow('UNAUTHENTICATED');
    });
  });

  describe('fan-out of real outbox events', () => {
    it('a placed order reaches its store and its customer, not others', async () => {
      const { shop, productId } = await orders.pricedShop(ops);
      const other = await orders.pricedShop(ops);
      const merchantSocket = await connect({ token: tokenOf(shop.owner) });
      const otherMerchant = await connect({ token: tokenOf(other.shop.owner) });
      const strangers = collect(otherMerchant, 'order.created');

      const placed = await orders.placeOrder(shop, productId);
      const customerSocket = await connect({ token: tokenOf(placed.customer.auth) });

      const created = next(merchantSocket, 'order.created');
      const status = next(customerSocket, 'order.status_changed');
      await fanout.publish(await outboxJob(placed.orderId, 'order.placed'));

      await expect(created).resolves.toMatchObject({
        orderId: placed.orderId,
        storeId: shop.storeId,
      });
      await expect(status).resolves.toMatchObject({ orderId: placed.orderId, status: 'PLACED' });
      await settle();
      expect(strangers).toEqual([]);
    });

    it('a status change reaches both, with the version; no personal data', async () => {
      const { shop, productId } = await orders.pricedShop(ops);
      const placed = await orders.placeOrder(shop, productId);
      await orders.merchant(shop.owner, placed.orderId, 'accept').expect(200);
      const merchantSocket = await connect({ token: tokenOf(shop.owner) });
      const customerSocket = await connect({ token: tokenOf(placed.customer.auth) });

      const toStore = next(merchantSocket, 'order.status_changed');
      const toCustomer = next(customerSocket, 'order.status_changed');
      await fanout.publish(await outboxJob(placed.orderId, 'order.accepted'));

      const payload = await toStore;
      expect(payload).toMatchObject({ orderId: placed.orderId, status: 'ACCEPTED' });
      expect(typeof payload['version']).toBe('string');
      await expect(toCustomer).resolves.toMatchObject({ status: 'ACCEPTED' });
      expect(JSON.stringify(payload)).not.toMatch(/blue door|\+967|Crater/);
    });

    it('an offer reaches only the offered courier', async () => {
      const courier = await world.customer();
      const someoneElse = await world.customer();
      const courierSocket = await connect({ token: tokenOf(courier.auth) });
      const otherSocket = await connect({ token: tokenOf(someoneElse.auth) });
      const strangers = collect(otherSocket, 'delivery.offer_created');

      const offer = next(courierSocket, 'delivery.offer_created');
      await fanout.publish({
        messageId: '00000000-0000-4000-8000-000000000001',
        eventType: 'delivery.offered',
        aggregateType: 'delivery',
        aggregateId: '00000000-0000-4000-8000-0000000000d1',
        aggregateVersion: null,
        payload: {
          deliveryId: '00000000-0000-4000-8000-0000000000d1',
          offerId: '00000000-0000-4000-8000-0000000000f1',
          courierId: courier.userId,
          expiresAt: '2026-11-27T10:00:45.000Z',
        },
        headers: {},
        occurredAt: new Date().toISOString(),
      });

      await expect(offer).resolves.toMatchObject({
        offerId: '00000000-0000-4000-8000-0000000000f1',
        expiresAt: '2026-11-27T10:00:45.000Z',
      });
      await settle();
      expect(strangers).toEqual([]);
    });

    it('revoking a session disconnects its sockets, and only those', async () => {
      const c = await world.customer();
      const revoked = await connect({ token: tokenOf(c.auth) });
      const bystander = await connect({ token: tokenOf((await world.customer()).auth) });
      const gone = next(revoked, 'disconnect');

      await world.http().post('/api/v1/auth/logout').set(c.auth).expect(200);
      const session = await prisma.userSession.findFirstOrThrow({
        where: { userId: c.userId },
      });
      await fanout.publish(await outboxJob(c.userId, 'identity.sessions_revoked'));

      await expect(gone).resolves.toBe('io server disconnect');
      expect(session.revokedAt).not.toBeNull();
      await settle();
      expect(bystander.connected).toBe(true);
    });

    it('a member removed from one merchant leaves its store rooms, and stays signed in', async () => {
      const geo = await world.geography(ops);
      const kept = await world.merchantWithStore(ops, geo);
      const left = await world.merchantWithStore(ops, geo);
      // The owner of `kept` also works at `left`, so removal there revokes no session.
      const me = await world.http().get('/api/v1/me').set(kept.owner).expect(200);
      const userId = me.body.data.id as string;
      await prisma.user.update({ where: { id: userId }, data: { emailVerifiedAt: new Date() } });
      const invite = await world
        .http()
        .post(`/api/v1/admin/merchants/${left.merchantId}/invitations`)
        .set(ops)
        .send({ email: me.body.data.email, role: 'STAFF', allBranches: true })
        .expect(201);
      await world
        .http()
        .post('/api/v1/me/merchant-invitations/accept')
        .set(kept.owner)
        .send({ token: invite.body.data.token })
        .expect(200);
      const socket = await connect({ token: tokenOf(kept.owner) });
      await settle();
      const member = await prisma.merchantMember.findFirstOrThrow({
        where: { merchantId: left.merchantId, userId },
      });

      await world
        .http()
        .delete(`/api/v1/admin/merchants/${left.merchantId}/members/${member.id}`)
        .set(ops)
        .expect(200);
      await fanout.publish(await outboxJob(left.merchantId, 'merchant.member_removed'));
      await settle();

      const server = app.get(RealtimeGateway).server;
      const [joined] = await server.in(`user:${userId}`).fetchSockets();
      expect(joined?.rooms).toContain(`store:${kept.storeId}`);
      expect(joined?.rooms).not.toContain(`store:${left.storeId}`);
      expect(socket.connected).toBe(true);
    });
  });
});
