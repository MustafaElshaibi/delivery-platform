import { Inject, Injectable, type OnApplicationShutdown } from '@nestjs/common';
import { Redis } from 'ioredis';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { redisOptionsFromUrl } from './redis-options.js';

/**
 * General-purpose Redis client (readiness, rate limiting, caches). Redis is never the source of
 * truth for business state (plan §3). Connects lazily so HTTP tests that do not use Redis do not
 * require it.
 */
@Injectable()
export class RedisService implements OnApplicationShutdown {
  readonly client: Redis;

  constructor(
    @Inject(APP_ENV) env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RedisService.name);
    this.client = new Redis({
      ...redisOptionsFromUrl(env.REDIS_URL),
      lazyConnect: true,
      connectTimeout: 2000,
      maxRetriesPerRequest: 1,
    });
    // Without a listener ioredis prints raw "Unhandled error event" stacks; log structurally.
    this.client.on('error', (error: Error) => {
      this.logger.warn({ err: { message: error.message } }, 'Redis connection error');
    });
  }

  async ping(): Promise<boolean> {
    if (this.client.status === 'wait' || this.client.status === 'end') {
      await this.client.connect();
    }
    return (await this.client.ping()) === 'PONG';
  }

  async onApplicationShutdown(): Promise<void> {
    if (this.client.status === 'ready') {
      await this.client.quit();
    } else {
      this.client.disconnect();
    }
  }
}
