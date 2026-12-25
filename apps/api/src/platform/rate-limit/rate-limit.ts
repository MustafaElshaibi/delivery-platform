import {
  type CountryCode,
  isSupportedCountry,
  parsePhoneNumberFromString,
} from 'libphonenumber-js/max';
import {
  type CanActivate,
  type ExecutionContext,
  Inject,
  Injectable,
  Module,
  SetMetadata,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import { createHash } from 'node:crypto';
import type { Request, Response } from 'express';
import { PinoLogger } from 'nestjs-pino';
import { APP_ENV } from '../../config/config.module.js';
import type { AppEnv } from '../../config/env.js';
import { ApiError } from '../http/api-error.js';
import { ErrorCode } from '../http/error-codes.js';
import { RedisService } from '../redis/redis.service.js';
import { LocalRateLimiter } from './local-rate-limiter.js';

/** Upper bound a rate-limit check may add to a request when Redis is slow. */
const REDIS_TIMEOUT_MS = 150;
const AUTH_RATE_LIMIT = 'dp:auth-rate-limit';
const SKIP_RATE_LIMIT = 'dp:skip-rate-limit';
const COURIER_LOCATION_RATE_LIMIT = 'dp:courier-location-rate-limit';

/** Login, registration, OTP, password and MFA routes: stricter per-IP limit + 5 min block. */
export const AuthRateLimit = () => SetMetadata(AUTH_RATE_LIMIT, true);
/** Exempts a route (health probes). */
export const SkipRateLimit = () => SetMetadata(SKIP_RATE_LIMIT, true);
/** Marks the courier location endpoint for an authenticated per-courier limit. */
export const CourierLocationRateLimit = () => SetMetadata(COURIER_LOCATION_RATE_LIMIT, true);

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
  /** Client key within the bucket (IP, or a hash of the submitted identifier). */
  key: string;
  limit: number;
  windowMs: number;
  blockMs: number;
  /** Sensitive buckets fall back to a bounded in-process limiter instead of failing open. */
  sensitive: boolean;
}

/** Login/registration/reset bodies carry the account identifier under one of these names. */
const IDENTIFIER_FIELDS = ['identifier', 'phone', 'email'] as const;

/** One key per account, however its number was typed: national, spaced or E.164. */
export function canonicalIdentifier(
  value: string,
  country: unknown,
  defaultRegion: string,
): string {
  if (value.includes('@')) return value.toLowerCase();
  const region = typeof country === 'string' && isSupportedCountry(country) ? country : undefined;
  const phone = parsePhoneNumberFromString(value, region ?? (defaultRegion as CountryCode));
  return phone?.number ?? value.toLowerCase();
}

function identifierKey(body: unknown, defaultRegion: string): string | null {
  if (typeof body !== 'object' || body === null) return null;
  for (const field of IDENTIFIER_FIELDS) {
    const value = (body as Record<string, unknown>)[field];
    if (typeof value === 'string' && value.trim().length > 0) {
      // Hashed: identifiers never appear in Redis keys or logs.
      const canonical = canonicalIdentifier(
        value.trim(),
        (body as Record<string, unknown>)['phoneCountry'],
        defaultRegion,
      );
      return createHash('sha256').update(canonical).digest('hex').slice(0, 32);
    }
  }
  return null;
}

/**
 * Per-client-IP rate limits shared by all API instances (T-FOUND-019).
 *
 * When Redis is unavailable:
 * - the general per-IP bucket FAILS OPEN (coarse abuse control only, logged);
 * - sensitive auth buckets fall back to a bounded in-process limiter (T-SEC-005), so login,
 *   registration, OTP and password endpoints are never left without a limit.
 * Auth routes are limited per IP **and** per submitted identifier (hashed), so one account
 * cannot be sprayed from many IPs, independent of carrier NAT. Account protections that must
 * hold regardless (login lockout, OTP and MFA attempt limits) are enforced in PostgreSQL.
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

  private readonly fallback = new LocalRateLimiter();

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const targets = [context.getHandler(), context.getClass()];
    if (this.reflector.getAllAndOverride<boolean>(SKIP_RATE_LIMIT, targets)) return true;

    const http = context.switchToHttp();
    const req = http.getRequest<Request>();
    const ip = req.ip ?? 'unknown';
    const buckets: Bucket[] = [
      {
        name: 'default',
        key: ip,
        limit: this.env.RATE_LIMIT_PER_MINUTE,
        windowMs: 60_000,
        blockMs: 60_000,
        sensitive: false,
      },
    ];
    if (this.reflector.getAllAndOverride<boolean>(AUTH_RATE_LIMIT, targets)) {
      const auth = {
        limit: this.env.AUTH_RATE_LIMIT_PER_MINUTE,
        windowMs: 60_000,
        blockMs: 5 * 60_000,
      };
      buckets.push({ name: 'auth', key: ip, ...auth, sensitive: true });
      const identifier = identifierKey(req.body, this.env.DEFAULT_PHONE_REGION);
      if (identifier) buckets.push({ name: 'auth-id', key: identifier, ...auth, sensitive: true });
    }

    for (const bucket of buckets) {
      const retryAfterMs = await this.hit(bucket);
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
  private async hit(bucket: Bucket): Promise<number> {
    if (this.redis.client.status !== 'ready') {
      if (this.redis.client.status === 'wait') {
        this.redis.ping().catch(() => undefined); // lazy first connection, not awaited
      }
      return this.unavailable(bucket);
    }
    try {
      const key = `rl:${bucket.name}:${bucket.key}`;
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
        { err: { message: (error as Error).message }, bucket: bucket.name },
        bucket.sensitive
          ? 'Rate limiter unavailable; using bounded in-process fallback'
          : 'Rate limiter unavailable; allowing request (fail-open)',
      );
      return this.unavailable(bucket);
    }
  }

  private unavailable(bucket: Bucket): number {
    return bucket.sensitive ? this.fallback.hit(`${bucket.name}:${bucket.key}`, bucket) : 0;
  }

  /** Shares the Redis script, outage policy, error envelope and Retry-After with other buckets. */
  async checkCourierLocation(userId: string, response: Response): Promise<void> {
    const retryAfterMs = await this.hit({
      name: 'courier-location',
      key: userId,
      limit: this.env.COURIER_LOCATION_RATE_LIMIT_PER_15_SECONDS,
      windowMs: 15_000,
      blockMs: 15_000,
      sensitive: false,
    });
    if (retryAfterMs > 0) {
      response.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
      throw new ApiError(429, ErrorCode.RATE_LIMITED, 'Too many requests. Please retry later.');
    }
  }

  /** One account's changing requests, whatever address they come from (ASVS 2.4.1). */
  async checkAccountWrite(userId: string, response: Response): Promise<void> {
    const retryAfterMs = await this.hit({
      name: 'account-write',
      key: userId,
      limit: this.env.ACCOUNT_WRITES_PER_MINUTE,
      windowMs: 60_000,
      blockMs: 60_000,
      sensitive: false,
    });
    if (retryAfterMs > 0) {
      response.setHeader('Retry-After', Math.ceil(retryAfterMs / 1000));
      throw new ApiError(429, ErrorCode.RATE_LIMITED, 'Too many requests. Please retry later.');
    }
  }
}

const READ_METHODS: ReadonlySet<string> = new Set(['GET', 'HEAD', 'OPTIONS']);

/**
 * Per-account limits. Runs after global authentication and permissions, when the verified
 * principal is available. Courier location has its own limit and uses up none of the other.
 */
@Injectable()
export class AccountRateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly rateLimit: RateLimitGuard,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    if (context.getType() !== 'http') return true;
    const location = this.reflector.getAllAndOverride<boolean>(COURIER_LOCATION_RATE_LIMIT, [
      context.getHandler(),
      context.getClass(),
    ]);
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { principal?: { userId: string } }>();
    if (location) {
      if (!req.principal) {
        throw new ApiError(401, ErrorCode.UNAUTHENTICATED, 'Authentication is required.');
      }
      await this.rateLimit.checkCourierLocation(req.principal.userId, http.getResponse<Response>());
    } else if (req.principal && !READ_METHODS.has(req.method)) {
      // Public routes carry no principal; the per-address limits cover them.
      await this.rateLimit.checkAccountWrite(req.principal.userId, http.getResponse<Response>());
    }
    return true;
  }
}

@Module({
  providers: [RateLimitGuard, AccountRateLimitGuard],
  exports: [RateLimitGuard, AccountRateLimitGuard],
})
export class RateLimitModule {}
