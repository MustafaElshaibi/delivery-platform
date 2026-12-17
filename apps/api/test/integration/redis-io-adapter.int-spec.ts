import { createServer as createHttpServer } from 'node:http';
import type { AddressInfo, Server, Socket } from 'node:net';
import { connect, createServer } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { type INestApplicationContext, Logger } from '@nestjs/common';
import { RedisIoAdapter } from '../../src/platform/realtime/redis-io.adapter.js';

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

  function startAdapter(url: string) {
    const adapter = new RedisIoAdapter(
      createHttpServer() as unknown as INestApplicationContext,
      url,
      [],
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
});
