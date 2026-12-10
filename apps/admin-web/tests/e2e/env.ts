import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';

/** Parallel checkouts run side by side on their own ports. */
export const API_PORT = Number(process.env.E2E_API_PORT ?? 3100);
export const WEB_PORT = Number(process.env.E2E_WEB_PORT ?? 3002);
export const API_URL = `http://localhost:${API_PORT}`;

/**
 * The console defaults to Arabic (T-WEB-010). The journeys assert English texts, so their browsers
 * carry the language cookie; the Arabic journey starts without it.
 */
export const ENGLISH = {
  cookies: [
    {
      name: 'dp_lang',
      value: 'en',
      domain: 'localhost',
      path: '/',
      expires: -1,
      httpOnly: false,
      secure: false,
      sameSite: 'Lax' as const,
    },
  ],
  origins: [],
};

/** Test-only super administrator created by global setup (never used outside the test DB). */
export const ADMIN_EMAIL = 'e2e-admin@example.test';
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
  // The payment registry journey replaces write-only credentials in this isolated test API.
  if (!values.COMMUNICATION_CREDENTIALS_KEY) {
    values.COMMUNICATION_CREDENTIALS_KEY = Buffer.alloc(32, 7).toString('base64');
  }
  return { ...values, APP_PORT: String(API_PORT), LOG_LEVEL: 'warn', NODE_ENV: 'test' };
}
