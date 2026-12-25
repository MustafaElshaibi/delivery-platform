import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { enrolAdminMfa } from './admin-session';
import { ADMIN_EMAIL, ADMIN_PASSWORD, apiTestEnv } from './env';

/**
 * Prepares the shared test database:
 * 1. takes the same advisory lock as the API integration tests and the admin-web e2e tests;
 * 2. removes identity rows from earlier runs (memberships first: they reference users);
 * 3. creates a super administrator with the real bootstrap CLI (no hard-coded hash) and enrols its
 *    authenticator through the API (Playwright starts the web servers first). The journey uses it
 *    only to prepare a market, city, merchant and branch through the real admin API.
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
    'mfa_recovery_codes',
    'verification_challenges',
    'refresh_tokens',
    'user_sessions',
    'user_roles',
  ]) {
    await client.query(`DELETE FROM ${table}`);
  }
  // Orders keep their customer and deliveries their courier forever (never cascade-deleted).
  // A merchant courier's branches go first (T-DELIVERY-011; RESTRICT foreign key).
  await client.query(
    'DELETE FROM courier_profile_stores WHERE user_id NOT IN (SELECT courier_id FROM delivery_offers UNION SELECT courier_id FROM delivery_assignments UNION SELECT courier_id FROM policy_revisions WHERE courier_id IS NOT NULL UNION SELECT courier_id FROM courier_own_change_declarations)',
  );
  await client.query(
    'DELETE FROM courier_profiles WHERE user_id NOT IN (SELECT courier_id FROM delivery_offers UNION SELECT courier_id FROM delivery_assignments UNION SELECT courier_id FROM policy_revisions WHERE courier_id IS NOT NULL UNION SELECT courier_id FROM courier_own_change_declarations)',
  );
  // Notifications of the accounts removed below (ADR-0015; RESTRICT foreign key).
  await client.query(
    'DELETE FROM notifications WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL)',
  );
  // Device tokens and their push deliveries belong to the users removed below (T-NOTIFY-003).
  await client.query(
    'DELETE FROM push_deliveries WHERE device_token_id IN (SELECT id FROM device_tokens WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL))',
  );
  await client.query(
    'DELETE FROM device_tokens WHERE user_id NOT IN (SELECT customer_id FROM orders UNION SELECT user_id FROM courier_profiles UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL)',
  );
  // Support records and reviews are never deleted either (ADR-0040, ADR-0042): their people stay.
  await client.query(
    `DELETE FROM users WHERE id NOT IN (
       SELECT customer_id FROM orders
       UNION SELECT user_id FROM courier_profiles
       UNION SELECT user_id FROM retention_holds WHERE user_id IS NOT NULL
       UNION SELECT requester_id FROM support_tickets WHERE requester_id IS NOT NULL
       UNION SELECT opened_by FROM support_tickets
       UNION SELECT assignee_id FROM support_tickets WHERE assignee_id IS NOT NULL
       UNION SELECT resolved_by FROM support_tickets WHERE resolved_by IS NOT NULL
       UNION SELECT author_id FROM support_ticket_messages WHERE author_id IS NOT NULL
       UNION SELECT actor_id FROM support_ticket_events WHERE actor_id IS NOT NULL
       UNION SELECT hidden_by FROM reviews WHERE hidden_by IS NOT NULL
     )`,
  );
  // A setup administrator kept for those records gives up the e2e address for the new one.
  await client.query(
    `UPDATE users SET email = 'retired-' || id::text || '@example.test' WHERE email = $1`,
    [ADMIN_EMAIL],
  );

  const apiDist = resolve(import.meta.dirname, '../../../api/dist');
  execFileSync(
    process.execPath,
    [resolve(apiDist, 'cli/bootstrap-admin.js'), '--email', ADMIN_EMAIL, '--name', 'E2E Setup'],
    { env: { ...process.env, ...env, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASSWORD }, stdio: 'pipe' },
  );

  await enrolAdminMfa();

  // Storage buckets for product pictures (T-CATALOG-003): the portal uploads from its own origin,
  // which apiTestEnv() allows.
  if (env.STORAGE_ENDPOINT) {
    execFileSync(process.execPath, [resolve(apiDist, 'cli/storage-setup.js')], {
      env: { ...process.env, ...env },
      stdio: 'pipe',
    });
  }

  return async () => {
    await client.end(); // releases the advisory lock
  };
}
