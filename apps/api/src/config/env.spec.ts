import { ConfigValidationError, parseEnv } from './env.js';

const valid = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://:p@localhost:6379/0',
  OTP_HMAC_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('parseEnv', () => {
  it('applies defaults and coerces types', () => {
    const env = parseEnv({
      ...valid,
      APP_PORT: '4000',
      CORS_ORIGINS: 'http://a.test, https://b.test',
    });
    expect(env.APP_PORT).toBe(4000);
    expect(env.LOG_LEVEL).toBe('info');
    expect(env.SWAGGER_ENABLED).toBe(false);
    expect(env.CORS_ORIGINS).toEqual(['http://a.test', 'https://b.test']);
  });

  it('rejects missing and malformed values with readable issues', () => {
    expect(() => parseEnv({ NODE_ENV: 'development', DATABASE_URL: 'mysql://x' })).toThrow(
      ConfigValidationError,
    );
    try {
      parseEnv({ NODE_ENV: 'development', DATABASE_URL: 'mysql://x' });
    } catch (error) {
      const issues = (error as ConfigValidationError).issues.join('\n');
      expect(issues).toMatch(/DATABASE_URL/);
      expect(issues).toMatch(/REDIS_URL/);
    }
  });

  it('uses the approved D-002c session defaults (minutes)', () => {
    const env = parseEnv(valid);
    const day = 24 * 60;
    expect([env.SESSION_MOBILE_ABSOLUTE_MINUTES, env.SESSION_MOBILE_IDLE_MINUTES]).toEqual([
      90 * day,
      30 * day,
    ]);
    expect([
      env.SESSION_COURIER_MOBILE_ABSOLUTE_MINUTES,
      env.SESSION_COURIER_MOBILE_IDLE_MINUTES,
    ]).toEqual([30 * day, 7 * day]);
    expect([
      env.SESSION_MERCHANT_WEB_ABSOLUTE_MINUTES,
      env.SESSION_MERCHANT_WEB_IDLE_MINUTES,
    ]).toEqual([7 * day, 12 * 60]);
    expect([env.SESSION_ADMIN_WEB_ABSOLUTE_MINUTES, env.SESSION_ADMIN_WEB_IDLE_MINUTES]).toEqual([
      12 * 60,
      30,
    ]);
    expect(env.ACCESS_TOKEN_TTL_SECONDS).toBe(600);
  });

  it('uses the approved D-006 and D-021 order defaults', () => {
    const env = parseEnv(valid);
    expect([
      env.QUOTE_TTL_MINUTES,
      env.ORDER_ACCEPT_REMINDER_MINUTES,
      env.ORDER_ACCEPT_TIMEOUT_MINUTES,
      env.ORDER_SWEEP_INTERVAL_SECONDS,
    ]).toEqual([5, 3, 8, 30]);
    expect([env.CASH_ACTIVE_ORDERS_NEW, env.CASH_ACTIVE_ORDERS_ESTABLISHED]).toEqual([1, 2]);
    expect(env.CASH_ESTABLISHED_MIN_COMPLETED_ORDERS).toBeUndefined(); // not approved yet
    expect(() => parseEnv({ ...valid, ORDER_ACCEPT_TIMEOUT_MINUTES: '1' })).toThrow(
      ConfigValidationError,
    );
  });

  it('uses the approved D-008 dispatch defaults and leaves unapproved values unset', () => {
    const env = parseEnv(valid);
    expect(env.DISPATCH_OFFER_TTL_SECONDS).toBe(45);
    expect(env.DISPATCH_RADII_METERS).toEqual([3000, 5000]);
    expect(env.DISPATCH_LOCATION_MAX_AGE_SECONDS).toBe(120);
    expect([env.DISPATCH_ESCALATE_AFTER_OFFERS, env.DISPATCH_ESCALATE_AFTER_MINUTES]).toEqual([
      5, 5,
    ]);
    expect(env.DISPATCH_MAX_RADIUS_METERS).toBeUndefined();
    expect(env.COURIER_ARRIVAL_ESTIMATE_MINUTES).toBeUndefined();
    expect(env.COURIER_CASH_EXPOSURE_LIMIT_MINOR).toBeUndefined();
    expect(
      parseEnv({ ...valid, COURIER_CASH_EXPOSURE_LIMIT_MINOR: '5000000' })
        .COURIER_CASH_EXPOSURE_LIMIT_MINOR,
    ).toBe(5000000n);
    expect(() => parseEnv({ ...valid, DISPATCH_RADII_METERS: '5000,3000' })).toThrow(
      ConfigValidationError,
    );
  });

  it('rejects invalid CORS origins', () => {
    expect(() => parseEnv({ ...valid, CORS_ORIGINS: 'not-a-url' })).toThrow(ConfigValidationError);
  });

  it('forbids Swagger in production', () => {
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: 'production',
        SWAGGER_ENABLED: 'true',
        DATABASE_URL: 'postgresql://u:real@db:5432/x',
      }),
    ).toThrow(/SWAGGER_ENABLED/);
  });

  it('forbids placeholder credentials in deployed environments', () => {
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: 'staging',
        DATABASE_URL: 'postgresql://u:change-me-local-only@db:5432/x',
      }),
    ).toThrow(/placeholder/);
  });

  it('never echoes secret values in the error message', () => {
    try {
      parseEnv({
        NODE_ENV: 'development',
        DATABASE_URL: 'mysql://user:SuperSecret@x',
        REDIS_URL: '',
      });
    } catch (error) {
      expect((error as Error).message).not.toContain('SuperSecret');
    }
  });
});
