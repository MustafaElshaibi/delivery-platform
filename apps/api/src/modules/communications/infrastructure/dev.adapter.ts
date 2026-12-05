import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { RedisService } from '../../../platform/redis/redis.service.js';
import type { OutboundCode, ProviderAdapter, ProviderResult } from '../domain/delivery.js';

/** Redis key where the development provider stores the last code of a challenge. */
export const devOtpKey = (challengeId: string) => `dev:otp:${challengeId}`;

/**
 * DEVELOPMENT ONLY. Stores the code in Redis (10 min) so developers/tests can read it.
 * Never logs the code. Refuses to run in production.
 */
@Injectable()
export class DevProviderAdapter implements ProviderAdapter {
  readonly key = 'dev';
  readonly developmentOnly = true;
  readonly channels = ['SMS', 'EMAIL'] as const;

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly redis: RedisService,
  ) {}

  async send(message: OutboundCode): Promise<ProviderResult> {
    if (this.env.NODE_ENV === 'production') {
      return { outcome: 'REJECTED', errorClass: 'DEV_PROVIDER_IN_PRODUCTION' };
    }
    await this.redis.ping(); // ensures the lazy connection is open
    await this.redis.client.set(devOtpKey(message.referenceId), message.code, 'EX', 600);
    return { outcome: 'ACCEPTED' };
  }
}
