import { randomUUID } from 'node:crypto';
import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo, Server, Socket } from 'node:net';
import { connect, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { type INestApplicationContext, Logger } from '@nestjs/common';
import { Emitter } from '@socket.io/redis-emitter';
import { Redis } from 'ioredis';
import { io as connectSocket } from 'socket.io-client';
import { REALTIME_PATH, RedisIoAdapter } from '../../src/platform/realtime/redis-io.adapter.js';

/**
 * Shutting the Socket.IO Redis adapter down must not abandon commands in flight.
 * `@socket.io/redis-adapter` sends (un)subscribe commands without handling their promises, so
 * closing the connection before Redis has answered used to raise "Connection is closed" as an
 * unhandled rejection: integration suites failed under load with every test passing, and a
 * production shutdown would see the same. Jest fails a test that leaves one behind, which is
 * the assertion here; the load is reproduced by a TCP proxy that delays Redis's replies.
 */
describe('Socket.IO Redis adapter shutdown (real Redis)', () => {
  const redisUrl = new URL(process.env.REDIS_URL!);
  const sockets = new Set<Socket>();
  const proxies: Server[] = [];

  async function slowRedis(replyDelayMs: number): Promise<string> {
    const proxy = createServer((client) => {
      const upstream = connect(Number(redisUrl.port), redisUrl.hostname);
      sockets.add(client).add(upstream);
      client.on('data', (chunk) => upstream.write(chunk));
      client.on('end', () => upstream.end());
      // Timers with one delay fire in order, so replies stay in order.
      upstream.on('data', (chunk) => {
        setTimeout(() => {
          if (client.writable) client.write(chunk);
        }, replyDelayMs).unref();
      });
      upstream.on('end', () => setTimeout(() => client.end(), replyDelayMs).unref());
      client.on('error', () => upstream.destroy());
      upstream.on('error', () => client.destroy());
    });
    proxies.push(proxy);
    await new Promise<void>((resolve) => proxy.listen(0, '127.0.0.1', resolve));
    const url = new URL(redisUrl);
    url.hostname = '127.0.0.1';
    url.port = String((proxy.address() as AddressInfo).port);
    return url.toString();
  }

  function startAdapter(url: string, prefix = process.env.REALTIME_CHANNEL_PREFIX!) {
    const adapter = new RedisIoAdapter(
      createHttpServer() as unknown as INestApplicationContext,
      url,
      [],
      prefix,
    );
    return { adapter, server: adapter.createIOServer(0) };
  }

  const warnings: unknown[] = [];
  const original = Logger.prototype.warn; // restored after each test
  beforeEach(() => {
    warnings.length = 0;
    Logger.prototype.warn = (message: unknown) => void warnings.push(message);
  });
  afterEach(() => {
    Logger.prototype.warn = original;
  });

  afterAll(async () => {
    for (const socket of sockets) socket.destroy();
    await Promise.all(proxies.map((proxy) => new Promise((done) => proxy.close(done))));
  });

  it('closes cleanly while the unsubscribe replies are still on their way', async () => {
    const { adapter, server } = startAdapter(await slowRedis(100));
    await sleep(1500); // connected and subscribed

    await adapter.close(server);
    await sleep(500);
    expect(warnings).toEqual([]); // every command was answered before the connection closed
  });

  it('closes cleanly before the connection has finished opening', async () => {
    const { adapter, server } = startAdapter(await slowRedis(100));

    await adapter.close(server);
    await sleep(1500);
    expect(warnings).toEqual([]);
  });

  it('closes within a bounded time when Redis never answers', async () => {
    const { adapter, server } = startAdapter(await slowRedis(60_000));
    await sleep(200);

    const startedAt = Date.now();
    await adapter.close(server);
    expect(Date.now() - startedAt).toBeLessThan(5_000);
    await sleep(500);
    // Abandoned by necessity: reported, not left unhandled.
    expect(warnings).toContain('Redis unsubscribe failed: Connection is closed.');
  });

  it('keeps installations that share one Redis server apart by channel prefix', async () => {
    // Redis channels ignore the database number, so only the prefix separates two runs.
    const own = `socket.io.a-${randomUUID()}`;
    const http = createHttpServer();
    const adapter = new RedisIoAdapter(
      http as unknown as INestApplicationContext,
      process.env.REDIS_URL!,
      [],
      own,
    );
    const server = adapter.createIOServer(0);
    server.on('connection', (socket) => void socket.join('operations'));
    await new Promise<void>((resolve) => http.listen(0, '127.0.0.1', resolve));
    const client = connectSocket(`http://127.0.0.1:${(http.address() as AddressInfo).port}`, {
      path: REALTIME_PATH,
      transports: ['websocket'],
    });
    const redis = new Redis(process.env.REDIS_URL!);
    const received: unknown[] = [];
    client.on('e', (value) => received.push(value));
    try {
      await new Promise<void>((resolve) => client.on('connect', resolve));
      await sleep(500); // subscribed
      const other = new Emitter(redis, { key: `socket.io.b-${randomUUID()}` });
      other.to('operations').emit('e', 'other');
      new Emitter(redis, { key: own }).to('operations').emit('e', 'mine');
      await sleep(500);
      expect(received).toEqual(['mine']);
    } finally {
      client.disconnect();
      await redis.quit();
      await adapter.close(server);
    }
  });
});
