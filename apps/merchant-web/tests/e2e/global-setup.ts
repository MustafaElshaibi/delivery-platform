import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { ADMIN_EMAIL, ADMIN_PASSWORD, apiTestEnv } from './env';

/**
 * Prepares the shared test database:
 * 1. takes the same advisory lock as the API integration tests and the admin-web e2e tests;
 * 2. removes identity rows from earlier runs (memberships first: they reference users);
 * 3. creates a super administrator with the real bootstrap CLI (no hard-coded hash). The journey
 *    uses it only to prepare a market, city, merchant and branch through the real admin API.
 * Returns the teardown that releases the lock. No worker is needed: nothing here sends a code.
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
    'merchant_member_stores',
    'merchant_members',
    'addresses',
    'courier_location_pings',
    'courier_locations',
    'courier_profiles',
    'mfa_recovery_codes',
    'verification_challenges',
    'refresh_tokens',
    'user_sessions',
    'user_roles',
  ]) {
    await client.query(`DELETE FROM ${table}`);
  }
  // Orders keep their customer forever (never cascade-deleted), so those accounts stay.
  await client.query('DELETE FROM users WHERE id NOT IN (SELECT customer_id FROM orders)');

  const apiDist = resolve(import.meta.dirname, '../../../api/dist');
  execFileSync(
    process.execPath,
    [resolve(apiDist, 'cli/bootstrap-admin.js'), '--email', ADMIN_EMAIL, '--name', 'E2E Setup'],
    { env: { ...process.env, ...env, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASSWORD }, stdio: 'pipe' },
  );

  return async () => {
    await client.end(); // releases the advisory lock
  };
}
