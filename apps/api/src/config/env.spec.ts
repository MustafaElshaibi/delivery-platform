import { ConfigValidationError, parseEnv } from './env.js';

const valid = {
  NODE_ENV: 'development',
  DATABASE_URL: 'postgresql://u:p@localhost:5432/db',
  REDIS_URL: 'redis://:p@localhost:6379/0',
  OTP_HMAC_SECRET: 'x'.repeat(32),
  MFA_ENCRYPTION_KEY: Buffer.alloc(32, 1).toString('base64'),
};

describe('parseEnv', () => {
  it('reads trusted proxy ranges and refuses anything else', () => {
    expect(
      parseEnv({ ...valid, TRUST_PROXY_SUBNETS: ' 172.31.240.0/24, loopback ' })
        .TRUST_PROXY_SUBNETS,
    ).toEqual(['172.31.240.0/24', 'loopback']);
    expect(parseEnv(valid).TRUST_PROXY_SUBNETS).toEqual([]);
    expect(() => parseEnv({ ...valid, TRUST_PROXY_SUBNETS: 'everyone' })).toThrow(
      ConfigValidationError,
    );
  });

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

  it('keeps only infrastructure timings; business policies live in the database (ADR-0012)', () => {
    const env = parseEnv(valid);
    expect([env.ORDER_SWEEP_INTERVAL_SECONDS, env.DISPATCH_SWEEP_INTERVAL_SECONDS]).toEqual([
      30, 30,
    ]);
    for (const gone of [
      'DISPATCH_RADII_METERS',
      'COURIER_CASH_EXPOSURE_LIMIT_MINOR',
      'QUOTE_TTL_MINUTES',
    ]) {
      expect(gone in env).toBe(false);
    }
  });

  it('rejects invalid CORS origins', () => {
    expect(() => parseEnv({ ...valid, CORS_ORIGINS: 'not-a-url' })).toThrow(ConfigValidationError);
  });

  it('requires a sender with SMTP_URL and refuses a mail catcher in production', () => {
    expect(() => parseEnv({ ...valid, SMTP_URL: 'smtp://127.0.0.1:1025' })).toThrow(/EMAIL_FROM/);
    expect(() =>
      parseEnv({
        ...valid,
        NODE_ENV: 'production',
        SMTP_URL: 'smtp://mailpit:1025',
        EMAIL_FROM: 'no-reply@example.com',
      }),
    ).toThrow(/mail catcher/);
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

  it('refuses the maps test adapter in production', () => {
    expect(
      parseEnv({ ...valid, MAPS_TEST_ADAPTER_ENABLED: 'true' }).MAPS_TEST_ADAPTER_ENABLED,
    ).toBe(true);
    expect(() =>
      parseEnv({ ...valid, NODE_ENV: 'production', MAPS_TEST_ADAPTER_ENABLED: 'true' }),
    ).toThrow(/test maps adapter/);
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

describe('parseEnv: observability', () => {
  it('keeps telemetry off by default and needs no endpoint then', () => {
    const env = parseEnv({ ...valid, OTEL_EXPORTER_OTLP_ENDPOINT: '' });
    expect(env.OTEL_ENABLED).toBe(false);
    expect(env.OTEL_EXPORTER_OTLP_ENDPOINT).toBeUndefined();
    expect(env.OTEL_TRACES_SAMPLE_RATIO).toBe(1);
  });

  it('requires an OTLP/HTTP endpoint and a sane ratio when enabled', () => {
    const on = { ...valid, OTEL_ENABLED: 'true' };
    expect(() => parseEnv(on)).toThrow('OTEL_EXPORTER_OTLP_ENDPOINT');
    expect(() => parseEnv({ ...on, OTEL_EXPORTER_OTLP_ENDPOINT: 'grpc://c:4317' })).toThrow(
      ConfigValidationError,
    );
    const env = parseEnv({
      ...on,
      OTEL_EXPORTER_OTLP_ENDPOINT: 'http://127.0.0.1:4318',
      OTEL_TRACES_SAMPLE_RATIO: '0.25',
    });
    expect(env.OTEL_TRACES_SAMPLE_RATIO).toBe(0.25);
    expect(() => parseEnv({ ...valid, OTEL_TRACES_SAMPLE_RATIO: '2' })).toThrow(
      ConfigValidationError,
    );
  });
});
