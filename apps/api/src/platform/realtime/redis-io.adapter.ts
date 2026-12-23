import type { IncomingMessage } from 'node:http';
import type { INestApplicationContext } from '@nestjs/common';
import { Logger } from '@nestjs/common';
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

/** How long shutdown waits for Redis to answer what is already sent before dropping it. */
const QUIT_TIMEOUT_MS = 1_000;

/** The commands `@socket.io/redis-adapter` sends without handling the promise they return. */
const UNHANDLED_BY_ADAPTER = [
  'publish',
  'subscribe',
  'psubscribe',
  'unsubscribe',
  'punsubscribe',
] as const;

/**
 * Socket.IO with the Redis adapter (plan §12.5): the worker publishes through the Redis emitter,
 * and every API instance delivers to its own sockets. Two dedicated connections (publish and
 * subscribe); they reconnect on their own. If Redis is down, sockets stay connected and clients
 * keep their REST state; events published meanwhile are lost, which the reconnect contract
 * allows (clients refetch, docs/realtime-events.md).
 */
export class RedisIoAdapter extends IoAdapter {
  private readonly log = new Logger(RedisIoAdapter.name);
  private readonly pub: Redis;
  private readonly sub: Redis;

  constructor(
    app: INestApplicationContext,
    redisUrl: string,
    private readonly corsOrigins: string[],
    private readonly channelPrefix: string,
  ) {
    super(app);
    this.pub = new Redis(redisUrl, { maxRetriesPerRequest: null });
    this.sub = this.pub.duplicate();
    for (const client of [this.pub, this.sub]) {
      client.on('error', () => {
        // Logged by the readiness check; the adapter retries on its own.
      });
      this.reportFailedCommands(client);
    }
  }

  /** Without this, such a command failing is an unhandled rejection, which ends the process. */
  private reportFailedCommands(client: Redis): void {
    const commands = client as unknown as Record<string, (...args: unknown[]) => Promise<unknown>>;
    for (const name of UNHANDLED_BY_ADAPTER) {
      const send = commands[name]!.bind(client);
      commands[name] = (...args) => {
        const sent = send(...args);
        sent.catch((error: Error) => {
          this.log.warn(`Redis ${name} failed: ${error.message}`);
        });
        return sent;
      };
    }
  }

  override createIOServer(port: number, options?: ServerOptions): Server {
    const server = super.createIOServer(port, {
      ...(options ?? {}),
      serveClient: false,
      path: REALTIME_PATH,
      cors: { origin: this.corsOrigins, credentials: true },
      // CORS headers do not stop a WebSocket: a browser's Origin is checked at the handshake.
      // Mobile apps send none.
      allowRequest: (req: IncomingMessage, decide: (error: null, allow: boolean) => void) => {
        const { origin } = req.headers;
        decide(null, origin === undefined || this.corsOrigins.includes(origin));
      },
      // Small messages only; nothing from clients is processed (docs/realtime-events.md).
      maxHttpBufferSize: 16 * 1024,
      pingInterval: 25_000,
      pingTimeout: 20_000,
    } as ServerOptions) as Server;
    server.adapter(createAdapter(this.pub, this.sub, { key: this.channelPrefix }));
    return server;
  }

  override async close(server: Server): Promise<void> {
    // Closing the server sends the unsubscribe commands; their replies are still on the way.
    await super.close(server);
    await Promise.all([this.pub, this.sub].map((client) => this.quit(client)));
  }

  /**
   * QUIT is answered after everything sent before it, so nothing is abandoned. A connection that
   * is down cannot answer, and one that does not answer in time must not hold up shutdown: both
   * are dropped.
   */
  private async quit(client: Redis): Promise<void> {
    if (['ready', 'connect', 'connecting'].includes(client.status)) {
      let timer: NodeJS.Timeout | undefined;
      const answered = await Promise.race([
        client.quit().then(
          () => true,
          () => false,
        ),
        new Promise<boolean>((resolve) => {
          timer = setTimeout(() => resolve(false), QUIT_TIMEOUT_MS);
        }),
      ]);
      clearTimeout(timer);
      if (answered) return;
    }
    client.disconnect();
  }
}
