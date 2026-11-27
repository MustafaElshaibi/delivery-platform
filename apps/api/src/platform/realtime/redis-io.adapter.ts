import type { INestApplicationContext } from '@nestjs/common';
import { IoAdapter } from '@nestjs/platform-socket.io';
import { createAdapter } from '@socket.io/redis-adapter';
import { Redis } from 'ioredis';
import type { Server, ServerOptions } from 'socket.io';

/**
 * Where the gateway listens: under the API prefix (the reverse proxy needs no new rule) but not
 * under any REST route, because Socket.IO answers every HTTP request below its path (so the
 * tickets at /api/v1/realtime/tickets must stay outside it).
 */
export const REALTIME_PATH = '/api/v1/socket';

/**
 * Socket.IO with the Redis adapter (plan §12.5): the worker publishes through the Redis emitter,
 * and every API instance delivers to its own sockets. Two dedicated connections (publish and
 * subscribe); they reconnect on their own. If Redis is down, sockets stay connected and clients
 * keep their REST state; events published meanwhile are lost, which the reconnect contract
 * allows (clients refetch, docs/realtime-events.md).
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly pub: Redis;
  private readonly sub: Redis;

  constructor(
    app: INestApplicationContext,
    redisUrl: string,
    private readonly corsOrigins: string[],
  ) {
    super(app);
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.sub = this.pub.duplicate();
    for (const client of [this.pub, this.sub]) {
      client.on('error', () => {
        // Logged by the readiness check; the adapter retries on its own.
      });
    }
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...(options ?? {}),
      serveClient: false,
      path: REALTIME_PATH,
      cors: { origin: this.corsOrigins, credentials: true },
      // Small messages only; nothing from clients is processed (docs/realtime-events.md).
      maxHttpBufferSize: 16 * 1024,
      pingInterval: 25_000,
      pingTimeout: 20_000,
    } as ServerOptions) as Server;
    server.adapter(createAdapter(this.pub, this.sub));
    return server;
  }

  override async close(server: Server): Promise<void> {
    await super.close(server);
    this.pub.disconnect();
    this.sub.disconnect();
  }
}
