import type { ExecutionContext } from '@nestjs/common';
import type { Reflector } from '@nestjs/core';
import type { PinoLogger } from 'nestjs-pino';
import type { AppEnv } from '../../config/env.js';
import { ApiError } from '../http/api-error.js';
import type { RedisService } from '../redis/redis.service.js';
import { LocalRateLimiter } from './local-rate-limiter.js';
import { CourierLocationRateLimitGuard, RateLimitGuard } from './rate-limit.js';
import { canonicalIdentifier } from './rate-limit.js';

describe('LocalRateLimiter', () => {
  const limit = { limit: 2, windowMs: 1_000, blockMs: 5_000 };

  it('allows up to the limit in a window, then blocks for blockMs', () => {
    let now = 0;
    const rl = new LocalRateLimiter(100, () => now);
    expect(rl.hit('k', limit)).toBe(0);
    expect(rl.hit('k', limit)).toBe(0);
    expect(rl.hit('k', limit)).toBe(5_000);
    now = 4_000;
    expect(rl.hit('k', limit)).toBe(1_000); // still blocked
    now = 5_001;
    expect(rl.hit('k', limit)).toBe(0); // block over, new window
  });

  it('starts a new window after windowMs', () => {
    let now = 0;
    const rl = new LocalRateLimiter(100, () => now);
    rl.hit('k', limit);
    rl.hit('k', limit);
    now = 1_000;
    expect(rl.hit('k', limit)).toBe(0);
  });

  it('keeps memory bounded', () => {
    const now = 0;
    const rl = new LocalRateLimiter(50, () => now);
    for (let i = 0; i < 500; i += 1) rl.hit(`k${i}`, limit);
    expect(rl.size).toBeLessThanOrEqual(50);
  });
});

describe('RateLimitGuard when Redis is unavailable', () => {
  const env = { RATE_LIMIT_PER_MINUTE: 2, AUTH_RATE_LIMIT_PER_MINUTE: 3 } as AppEnv;
  const redis = {
    client: { status: 'end' },
    ping: () => Promise.resolve('PONG'),
  } as unknown as RedisService;
  const logger = { setContext: () => undefined, warn: () => undefined } as unknown as PinoLogger;

  function guardFor(auth: boolean) {
    const reflector = {
      getAllAndOverride: (key: string) => (key === 'dp:auth-rate-limit' ? auth : false),
    } as unknown as Reflector;
    return new RateLimitGuard(reflector, redis, env, logger);
  }

  function context(ip: string, body: unknown): ExecutionContext {
    const headers: Record<string, unknown> = {};
    return {
      getType: () => 'http',
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({ ip, body }),
        getResponse: () => ({ setHeader: (k: string, v: unknown) => (headers[k] = v) }),
      }),
    } as unknown as ExecutionContext;
  }

  async function attempts(guard: RateLimitGuard, n: number, ip: string, body: unknown) {
    const results: (number | 'ok')[] = [];
    for (let i = 0; i < n; i += 1) {
      try {
        await guard.canActivate(context(ip, body));
        results.push('ok');
      } catch (e) {
        results.push(e instanceof ApiError ? e.getStatus() : -1);
      }
    }
    return results;
  }

  it('general routes fail open (coarse control only)', async () => {
    expect(await attempts(guardFor(false), 10, '10.0.0.1', {})).toEqual(Array(10).fill('ok'));
  });

  it('auth routes stay limited per IP with the bounded fallback', async () => {
    const res = await attempts(guardFor(true), 5, '10.0.0.2', { password: 'x' });
    expect(res).toEqual(['ok', 'ok', 'ok', 429, 429]);
  });

  it('auth routes are also limited per identifier across many IPs', async () => {
    const guard = guardFor(true);
    const res: (number | 'ok')[] = [];
    for (let i = 0; i < 5; i += 1) {
      res.push(
        ...(await attempts(guard, 1, `10.1.0.${i}`, { identifier: ' Victim@Example.test ' })),
      );
    }
    expect(res).toEqual(['ok', 'ok', 'ok', 429, 429]);
    // A different account from the same IPs is unaffected.
    expect(await attempts(guard, 1, '10.1.0.9', { identifier: 'other@example.test' })).toEqual([
      'ok',
    ]);
  });
});

describe('rate-limit identifier key (T-GEO-009)', () => {
  it('gives every way of writing one number the same key', () => {
    for (const [typed, country] of [
      ['771 234 567', undefined],
      ['+967771234567', undefined],
      ['771234567', 'YE'],
    ] as const) {
      expect(canonicalIdentifier(typed, country, 'YE')).toBe('+967771234567');
    }
    expect(canonicalIdentifier('0501234567', 'SA', 'YE')).toBe('+966501234567');
    expect(canonicalIdentifier('A@B.com', 'SA', 'YE')).toBe('a@b.com');
  });
});

describe('CourierLocationRateLimitGuard', () => {
  const checked: string[] = [];
  const checkCourierLocation = async (userId: string) => {
    checked.push(userId);
  };
  const rateLimit = { checkCourierLocation } as unknown as RateLimitGuard;
  const reflector = {
    getAllAndOverride: (key: string) => key === 'dp:courier-location-rate-limit',
  } as unknown as Reflector;
  const guard = new CourierLocationRateLimitGuard(reflector, rateLimit);

  function context(userId?: string): ExecutionContext {
    const response = { setHeader: () => undefined };
    return {
      getType: () => 'http',
      getHandler: () => undefined,
      getClass: () => undefined,
      switchToHttp: () => ({
        getRequest: () => ({ principal: userId ? { userId } : undefined }),
        getResponse: () => response,
      }),
    } as unknown as ExecutionContext;
  }

  beforeEach(() => checked.splice(0));

  it('keys the location check by the authenticated user', async () => {
    await expect(guard.canActivate(context('courier-1'))).resolves.toBe(true);
    expect(checked).toEqual(['courier-1']);
  });

  it('rejects a missing principal before using the limiter', async () => {
    await expect(guard.canActivate(context())).rejects.toMatchObject({ status: 401 });
    expect(checked).toEqual([]);
  });
});
