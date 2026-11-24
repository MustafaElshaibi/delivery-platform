import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { ADMIN_EMAIL, ADMIN_PASSWORD, apiTestEnv } from './env';

/**
 * Prepares the shared test database:
 * 1. takes the same advisory lock as the API integration tests (no concurrent runs);
 * 2. removes identity rows from earlier runs;
 * 3. creates the e2e super administrator with the real bootstrap CLI (no hard-coded hash).
 * Returns the teardown that releases the lock.
 */
export default async function globalSetup(): Promise<() => Promise<void>> {
  const env = apiTestEnv();
  const client = new pg.Client({ connectionString: env.DATABASE_URL });
  await client.connect();
  const lock = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
    ['dp-integration-tests'],
  );
  if (!lock.rows[0]?.locked) {
    await client.end();
    throw new Error('The test database is in use by another test run.');
  }
  for (const table of [
    'addresses',
    'mfa_recovery_codes',
    'verification_challenges',
    'refresh_tokens',
    'user_sessions',
    'user_roles',
    'users',
  ]) {
    await client.query(`DELETE FROM ${table}`);
  }

  execFileSync(
    process.execPath,
    [
      resolve(import.meta.dirname, '../../../api/dist/cli/bootstrap-admin.js'),
      '--email',
      ADMIN_EMAIL,
      '--name',
      'E2E Admin',
    ],
    { env: { ...process.env, ...env, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASSWORD }, stdio: 'pipe' },
  );

  return async () => {
    await client.end(); // releases the advisory lock
  };
}
