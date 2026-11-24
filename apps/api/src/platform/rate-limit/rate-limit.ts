import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Module,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { ApiError } from '../http/api-error.js';
import { ErrorCode } from '../http/error-codes.js';
import { RedisService } from '../redis/redis.service.js';

/** Upper bound a rate-limit check may add to a request when Redis is slow. */
const REDIS_TIMEOUT_MS = 150;
const AUTH_RATE_LIMIT = 'dp:auth-rate-limit';
const SKIP_RATE_LIMIT = 'dp:skip-rate-limit';

/** Login, registration, OTP, password and MFA routes: stricter per-IP limit + 5 min block. */
export const AuthRateLimit = () => SetMetadata(AUTH_RATE_LIMIT, true);
/** Exempts a route (health probes). */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT, true);

/**
 * Fixed window + block, atomic in Redis. KEYS[1] = counter, KEYS[2] = block marker.
 * ARGV: window ms, limit, block ms. Returns {hits, blocked(0/1), retryAfterMs}.
 */
const SCRIPT = `
local blockTtl = redis.call('PTTL', KEYS[2])
if blockTtl > 0 then return {0, 1, blockTtl} end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
if hits > tonumber(ARGV[2]) then
  redis.call('SET', KEYS[2], '1', 'PX', ARGV[3])
  return {hits, 1, tonumber(ARGV[3])}
end
return {hits, 0, 0}
`;

interface Bucket {
  name: string;
  limit: number;
  windowMs: number;
  blockMs: number;
}

/**
 * Per-client-IP rate limits shared by all API instances (T-FOUND-019).
 *
 * FAIL-OPEN: if Redis is unavailable the request is allowed and a warning is logged. These
 * limits are coarse abuse control. Protection that must not fail open is enforced in PostgreSQL
 * by the identity module (progressive login lockout, OTP resend/hourly/attempt limits,
 * MFA attempt limit).
 *
 * Implemented in-house instead of @nestjs/throttler: throttler 6.8 is CommonJS and `require()`s
 * the ESM-only NestJS 12, which Jest's ESM runtime rejects (ADR-0002 addendum).
 */
@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly redis: RedisService,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly logger: PinoLogger,
  ) {
    this.logger.setContext(RateLimitGuard.name);
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT, targets)) return true;

    const buckets: Bucket[] = [
      { name: 'default', limit: this.env.RATE_LIMIT_PER_MINUTE, windowMs: 60_000, blockMs: 60_000 },
    ];
    if (this.reflector.getAllAndOverride<boolean>(AUTH_RATE_LIMIT, targets)) {
      buckets.push({
        name: 'auth',
        limit: this.env.AUTH_RATE_LIMIT_PER_MINUTE,
        windowMs: 60_000,
        blockMs: 5 * 60_000,
      });
    }

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const client = req.ip ?? 'unknown';
    for (const bucket of buckets) {
      const retryAfterMs = await this.hit(bucket, client);
      if (retryAfterMs > 0) {
        http.getResponse<Response>().setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
        throw new ApiError(429, ErrorCode.RATE_LIMITED, 'Too many requests. Please retry later.');
      }
    }
    return true;
  }

  /**
   * Returns 0 when allowed, otherwise the remaining block time in ms. Never makes a request
   * wait on Redis: if it is not connected we skip immediately (reconnecting in the background)
   * and each call is capped at REDIS_TIMEOUT_MS.
   */
  private async hit(bucket: Bucket, client: string): Promise<number> {
    if (this.redis.client.status !== 'ready') {
      if (this.redis.client.status === 'wait') {
        this.redis.ping().catch(() => undefined); // lazy first connection, not awaited
      }
      return 0;
    }
    try {
      const key = `rl:${bucket.name}:${client}`;
      const call = this.redis.client.eval(
        SCRIPT,
        2,
        `${key}:hits`,
        `${key}:block`,
        String(bucket.windowMs),
        String(bucket.limit),
        String(bucket.blockMs),
      ) as Promise<[number, number, number]>;
      let timer: NodeJS.Timeout | undefined;
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error('rate limiter timeout')), REDIS_TIMEOUT_MS);
      });
      const [, blocked, retryAfterMs] = await Promise.race([call, timeout]).finally(() =>
        clearTimeout(timer),
      );
      return blocked === 1 ? Math.max(retryAfterMs, 1) : 0;
    } catch (error) {
      this.logger.warn(
        { err: { message: (error as Error).message } },
        'Rate limiter unavailable; allowing request (fail-open)',
      );
      return 0;
    }
  }
}

@Module({ providers: [RateLimitGuard], exports: [RateLimitGuard] })
export class RateLimitModule {}
