import { Inject, Injectable, Logger } from '@nestjs/common';
import { Emitter } from '@socket.io/redis-emitter';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { RedisService } from '../../../platform/redis/redis.service.js';

/**
 * Socket events sent straight from a request, outside the outbox, for data that must not be
 * stored (the courier's position). Volatile and best effort: nothing is queued or retried, and a
 * Redis or socket failure is logged without the payload and never reaches the caller.
 */
@Injectable()
export class LivePublisher {
  private readonly logger = new Logger(LivePublisher.name);
  private readonly emitter: Emitter;

  constructor(
    private readonly redis: RedisService,
    @Inject(APP_ENV) env: AppEnv,
  ) {
    // The emitter ignores the promise of `publish`; unhandled, a failure would end the process.
    this.emitter = new Emitter(
      {
        publish: (channel: string, message: Buffer) => {
          redis.client.publish(channel, message).catch((error: Error) => {
            this.logger.warn(`Live event not published: ${error.message}`);
          });
        },
      },
      { key: env.REALTIME_CHANNEL_PREFIX },
    );
  }

  /** False while Redis is not connected (the first call starts connecting). */
  get available(): boolean {
    if (this.redis.client.status === 'wait') void this.redis.ping().catch(() => undefined);
    return this.redis.client.status === 'ready';
  }

  /** True once per `intervalSeconds` and key, across API instances. Rejects if Redis fails. */
  async claim(key: string, intervalSeconds: number): Promise<boolean> {
    const set = await this.redis.client.set(key, '1', 'PX', intervalSeconds * 1000, 'NX');
    return set === 'OK';
  }

  emit(room: string, event: string, payload: Record<string, unknown>): void {
    if (this.available) this.emitter.volatile.to(room).emit(event, payload);
  }
}
