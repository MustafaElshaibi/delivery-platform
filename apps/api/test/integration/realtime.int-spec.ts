import type { INestApplication } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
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
import {
  MAX_SOCKETS_PER_USER,
  SESSION_RECHECK_MS,
} from '../../src/modules/realtime/presentation/realtime.gateway.js';
import { OrderParties } from '../../src/modules/ordering/ordering.public.js';
import { createTestApp } from '../helpers/create-test-app.js';
import { type Auth, marketplace, PASSWORD } from '../helpers/marketplace.js';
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
    await fanout.onApplicationShutdown();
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

    it('a browser may connect only from a configured origin, whatever it holds', async () => {
      const c = await world.customer();
      const from = (origin: string) =>
        new Promise<string>((resolve) => {
          const socket = io(url, {
            path: REALTIME_PATH,
            auth: { token: tokenOf(c.auth) },
            transports: ['websocket'],
            reconnection: false,
            forceNew: true,
            extraHeaders: { origin },
          });
          sockets.push(socket);
          socket.once('ready', () => resolve('ready'));
          socket.once('connect_error', () => resolve('refused'));
        });
      const [allowed] = parseEnv(process.env).CORS_ORIGINS;
      await expect(from(allowed!)).resolves.toBe('ready');
      await expect(from('https://evil.example')).resolves.toBe('refused');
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

  /**
   * T-SEC-001: what an already open socket may still receive after access is taken away. Session
   * revocation, suspension and member removal act at once through the worker; everything else is
   * brought up to date by the gateway's own re-check, every SESSION_RECHECK_MS.
   */
  describe('access taken away while a socket is open', () => {
    const server = () => app.get(RealtimeGateway).server;
    const roomsOf = async (userId: string) =>
      [...((await server().in(`user:${userId}`).fetchSockets())[0]?.rooms ?? [])]
        .filter((r) => r.startsWith('store:'))
        .sort();

    /** Connects and keeps the re-check the gateway armed for this socket, to run it now. */
    async function watched(auth: Auth) {
      const armed: (() => void)[] = [];
      const real = global.setInterval;
      global.setInterval = ((run: () => void, ms?: number) => {
        if (ms === SESSION_RECHECK_MS) armed.push(run);
        return real(run, ms);
      }) as typeof setInterval;
      try {
        const socket = await connect({ token: tokenOf(auth) });
        await settle(100);
        expect(armed).toHaveLength(1);
        const recheck = async () => {
          armed[0]!();
          await settle();
        };
        return { socket, recheck };
      } finally {
        global.setInterval = real;
      }
    }

    const userOf = async (auth: Auth) =>
      (await world.http().get('/api/v1/me').set(auth).expect(200)).body.data as {
        id: string;
        email: string;
      };

    /** An order.placed event for a store, as the worker would fan it out. */
    const orderAt = (storeId: string) => {
      const orderId = randomUUID();
      return fanout.publish({
        messageId: randomUUID(),
        eventType: 'order.placed',
        aggregateType: 'order',
        aggregateId: orderId,
        aggregateVersion: '1',
        payload: { orderId, storeId },
        headers: {},
        occurredAt: new Date().toISOString(),
      });
    };

    /** A merchant with two branches and, at it, a member whose account also owns another one. */
    async function twoBranches() {
      const geo = await world.geography(ops);
      const home = await world.merchantWithStore(ops, geo);
      const shop = await world.merchantWithStore(ops, geo);
      const second = (
        await world
          .http()
          .post(`/api/v1/admin/merchants/${shop.merchantId}/stores`)
          .set(ops)
          .send({
            name: 'Second branch',
            kind: 'RESTAURANT',
            cityId: geo.cityId,
            addressText: 'Crater, second branch',
            location: { lat: 12.7797, lng: 45.0367 },
            deliveryMode: 'PLATFORM_ONLY',
            prepTimeMinutes: 15,
          })
          .expect(201)
      ).body.data.id as string;
      const me = await userOf(home.owner);
      await prisma.user.update({ where: { id: me.id }, data: { emailVerifiedAt: new Date() } });
      const join = async (scope: { allBranches: true } | { storeIds: string[] }) => {
        const invite = await world
          .http()
          .post(`/api/v1/admin/merchants/${shop.merchantId}/invitations`)
          .set(ops)
          .send({ email: me.email, role: 'STAFF', ...scope })
          .expect(201);
        await world
          .http()
          .post('/api/v1/me/merchant-invitations/accept')
          .set(home.owner)
          .send({ token: invite.body.data.token })
          .expect(200);
      };
      await join({ allBranches: true });
      const all = [home.storeId, shop.storeId, second].map((id) => `store:${id}`).sort();
      return { home, shop, second, me, join, all };
    }

    it('an unchanged account keeps its socket and rooms', async () => {
      const t = await twoBranches();
      const { socket, recheck } = await watched(t.home.owner);
      await recheck();
      expect(socket.connected).toBe(true);
      expect(await roomsOf(t.me.id)).toEqual(t.all);
    });

    it('a removal nobody announced, then a narrower branch scope, leave those store rooms', async () => {
      const t = await twoBranches();
      const { socket, recheck } = await watched(t.home.owner);
      const got = collect(socket, 'order.created') as { storeId: string }[];
      /** Removes the membership; the worker's `merchant.member_removed` is not delivered here. */
      const remove = async () => {
        const member = await prisma.merchantMember.findFirstOrThrow({
          where: { merchantId: t.shop.merchantId, userId: t.me.id },
        });
        await world
          .http()
          .delete(`/api/v1/admin/merchants/${t.shop.merchantId}/members/${member.id}`)
          .set(ops)
          .expect(200);
      };

      // There is no in-place edit of a member's branches: removed, then invited for one only.
      await remove();
      await t.join({ storeIds: [t.shop.storeId] });
      await recheck();
      expect(await roomsOf(t.me.id)).toEqual(
        [`store:${t.home.storeId}`, `store:${t.shop.storeId}`].sort(),
      );
      await orderAt(t.second);
      await orderAt(t.shop.storeId);
      await settle();
      expect(got.map((e) => e.storeId)).toEqual([t.shop.storeId]);

      await remove();
      await recheck();
      await orderAt(t.shop.storeId);
      await settle();
      expect(got).toHaveLength(1);
      expect(await roomsOf(t.me.id)).toEqual([`store:${t.home.storeId}`]);
      expect(socket.connected).toBe(true);
    });

    it('a rejected merchant leaves its store rooms', async () => {
      const geo = await world.geography(ops);
      const shop = await world.merchantWithStore(ops, geo);
      const me = await userOf(shop.owner);
      const { socket, recheck } = await watched(shop.owner);
      expect(await roomsOf(me.id)).toEqual([`store:${shop.storeId}`]);
      // How a merchant becomes REJECTED is the state machine's; only access matters here.
      await prisma.merchant.update({
        where: { id: shop.merchantId },
        data: { status: 'REJECTED' },
      });
      const got = collect(socket, 'order.created');
      await recheck();
      await orderAt(shop.storeId);
      await settle();
      expect(got).toEqual([]);
      expect(await roomsOf(me.id)).toEqual([]);
    });

    it('a revoked account role ends the socket, and it cannot come back', async () => {
      const geo = await world.geography(ops);
      const courier = await world.courier(ops, geo.cityId);
      const { socket, recheck } = await watched(courier.auth);
      const gone = next(socket, 'disconnect');
      // Behind the application's back (the admin route ends the session itself): the gateway
      // must not depend on that.
      await prisma.userRoleGrant.delete({
        where: { userId_role: { userId: courier.userId, role: 'COURIER' } },
      });
      // The session itself is still valid: only what it may do changed.
      await world.http().get('/api/v1/me').set(courier.auth).expect(200);
      await recheck();
      await expect(gone).resolves.toBe('io server disconnect');
      await expect(connect({ token: tokenOf(courier.auth) })).rejects.toThrow('UNAUTHENTICATED');
    });

    it('a suspended account is disconnected, also if the event is lost, and stays out', async () => {
      const c = await world.customer();
      const announced = await connect({ token: tokenOf(c.auth) });
      const { socket: silent, recheck } = await watched(c.auth);
      const gone = next(silent, 'disconnect');
      await world
        .http()
        .post(`/api/v1/admin/users/${c.userId}/suspend`)
        .set(await world.superAdmin())
        .send({ reason: 'authorization test' })
        .expect(200);
      await recheck();
      await expect(gone).resolves.toBe('io server disconnect');

      const byEvent = next(announced, 'disconnect');
      await fanout.publish(await outboxJob(c.userId, 'identity.user_suspended'));
      await expect(byEvent).resolves.toBe('io server disconnect');
      await expect(connect({ token: tokenOf(c.auth) })).rejects.toThrow('UNAUTHENTICATED');
      const login = await world
        .http()
        .post('/api/v1/auth/login')
        .send({ identifier: c.phone, password: PASSWORD, clientType: 'CUSTOMER_APP' });
      expect(login.body.error.code).toBe('ACCOUNT_SUSPENDED');
    });

    it('a ticket of a session revoked before it is redeemed is refused', async () => {
      const c = await world.customer();
      const t = await world.http().post('/api/v1/realtime/tickets').set(c.auth).expect(201);
      await world.http().post('/api/v1/auth/logout').set(c.auth).expect(200);
      await expect(connect({ ticket: t.body.data.ticket })).rejects.toThrow('UNAUTHENTICATED');
    });
  });
});
