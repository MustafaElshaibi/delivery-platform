import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

export const API_PORT = 3100;
export const WEB_PORT = 3001;
export const API_URL = `http://localhost:${API_PORT}`;

/**
 * Test-only super administrator created by global setup (never used outside the test DB). It only
 * prepares the market, city, merchant and branch through the real admin API.
 */
export const ADMIN_EMAIL = 'e2e-merchant-setup-admin@example.test';
export const ADMIN_PASSWORD = 'e2e only admin passphrase';

/** Environment for the API under test: .env.test (test database, Redis DB 1, dev OTP). */
export function apiTestEnv(): Record<string, string> {
  const file = resolve(import.meta.dirname, '../../../../.env.test');
  // Locally: .env.test. In CI the workflow provides the variables in the environment.
  const fromFile = existsSync(file)
    ? (parseEnv(readFileSync(file, 'utf8')) as Record<string, string>)
    : {};
  const values = { ...fromFile };
  for (const [key, value] of Object.entries(process.env)) {
    if (value !== undefined && !(key in values)) values[key] = value;
  }
  if (!values.DATABASE_URL) {
    throw new Error('No test configuration: create .env.test from .env.test.example');
  }
  return { ...values, APP_PORT: String(API_PORT), LOG_LEVEL: 'warn', NODE_ENV: 'test' };
}
