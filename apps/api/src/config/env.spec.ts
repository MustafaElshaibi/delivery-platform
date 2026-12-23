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

  it('reads previous encryption keys and refuses unusable key sets', () => {
    const k = (n: number) => Buffer.alloc(32, n).toString('base64');
    const issues = (extra: Record<string, string>): string => {
      try {
        parseEnv({ ...valid, ...extra });
        return '';
      } catch (error) {
        return (error as ConfigValidationError).issues.join('\n');
      }
    };
    expect(parseEnv(valid).MFA_ENCRYPTION_PREVIOUS_KEYS).toEqual([]);
    expect(
      parseEnv({ ...valid, MFA_ENCRYPTION_PREVIOUS_KEYS: ` ${k(2)}, ${k(3)} ` })
        .MFA_ENCRYPTION_PREVIOUS_KEYS,
    ).toEqual([k(2), k(3)]);

    const short = Buffer.alloc(16, 9).toString('base64');
    expect(issues({ MFA_ENCRYPTION_PREVIOUS_KEYS: short })).toMatch(/32 bytes/);
    expect(issues({ MFA_ENCRYPTION_PREVIOUS_KEYS: short })).not.toContain(short);
    expect(issues({ MFA_ENCRYPTION_PREVIOUS_KEYS: k(1) })).toMatch(/lists a key twice/);
    expect(issues({ MFA_ENCRYPTION_PREVIOUS_KEYS: `${k(2)},${k(2)}` })).toMatch(
      /lists a key twice/,
    );
    expect(issues({ PAYOUT_DETAILS_PREVIOUS_KEYS: k(2) })).toMatch(/set PAYOUT_DETAILS_KEY/);
    expect(issues({ PAYOUT_DETAILS_KEY: k(1) })).toMatch(/same key as MFA_ENCRYPTION_KEY/);
    expect(issues({ COMMUNICATION_CREDENTIALS_KEY: k(4), PAYOUT_DETAILS_KEY: k(4) })).toMatch(
      /same key as COMMUNICATION_CREDENTIALS_KEY/,
    );
    // Moving apart after sharing one key: the old shared key stays readable for one purpose.
    expect(issues({ PAYOUT_DETAILS_KEY: k(5), PAYOUT_DETAILS_PREVIOUS_KEYS: k(1) })).toBe('');
    expect(issues({ OUTBOX_SEAL_PREVIOUS_SECRETS: 'too-short' })).toMatch(/32 characters/);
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

  it('keeps the second factor of staff and merchant owners on where deployed', () => {
    expect(parseEnv(valid).MERCHANT_OWNER_MFA_REQUIRED).toBe(true);
    for (const name of ['ADMIN_MFA_REQUIRED', 'MERCHANT_OWNER_MFA_REQUIRED']) {
      expect(() => parseEnv({ ...valid, [name]: 'false' })).not.toThrow();
      let issues = '';
      try {
        parseEnv({ ...valid, NODE_ENV: 'production', [name]: 'false' });
      } catch (error) {
        issues = (error as ConfigValidationError).issues.join('\n');
      }
      expect(issues).toContain(name);
    }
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
