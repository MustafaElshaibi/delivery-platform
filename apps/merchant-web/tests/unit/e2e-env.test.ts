import { afterEach, describe, expect, it, vi } from 'vitest';
import { apiTestEnv, WEB_PORT } from '../e2e/env';

/**
 * The browser tests pass their API, worker and CLI processes a complete environment: with
 * `ENV_FILE=none` the loader reads no file (apps/api/src/config/load-env-file.spec.ts proves it),
 * so a root `.env` (an SMTP relay, provider keys) never leaks into a run.
 */
describe('environment of the API under browser test', () => {
  afterEach(() => vi.unstubAllEnvs());

  it('forbids reading a root env file, even when the runner names one', () => {
    vi.stubEnv('DATABASE_URL', 'postgresql://unused@127.0.0.1:5432/unit_test');
    vi.stubEnv('ENV_FILE', '.env');
    expect(apiTestEnv()).toMatchObject({
      ENV_FILE: 'none',
      CORS_ORIGINS: `http://localhost:${WEB_PORT}`,
      MERCHANT_WEB_URL: `http://localhost:${WEB_PORT}`,
    });
  });
});
