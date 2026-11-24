import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { RedisService } from '../../../platform/redis/redis.service.js';

export interface OtpMessage {
  challengeId: string;
  channel: 'SMS' | 'EMAIL';
  /** Normalized phone (E.164) or email. */
  target: string;
  purpose: string;
  code: string;
}

/** Port for delivering verification codes (SMS/email). Real providers pending D-019. */
export interface OtpSender {
  readonly name: string;
  send(message: OtpMessage): Promise<void>;
}

export const OTP_SENDER = Symbol('OTP_SENDER');

/** Redis key where the development provider stores the last code of a challenge. */
export const devOtpKey = (challengeId: string) => `dev:otp:${challengeId}`;

/**
 * DEVELOPMENT ONLY. Stores the code in Redis (10 min) so developers/tests can read it.
 * Never logs the code. Refuses to run in production (config validation also rejects it).
 */
@Injectable()
export class DevOtpSender implements OtpSender {
  readonly name = 'dev';

  constructor(
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly redis: RedisService,
  ) {}

  async send(message: OtpMessage): Promise<void> {
    if (this.env.NODE_ENV === 'production') {
      throw new Error('DevOtpSender must never run in production');
    }
    await this.redis.ping(); // ensures the lazy connection is open
    await this.redis.client.set(devOtpKey(message.challengeId), message.code, 'EX', 600);
  }
}

/** Used when no provider is configured: delivery fails visibly (job retries, then FAILED). */
@Injectable()
export class DisabledOtpSender implements OtpSender {
  readonly name = 'disabled';

  async send(): Promise<void> {
    throw new Error('No OTP provider configured (OTP_PROVIDER=disabled; decision D-019)');
  }
}
