import { type ChildProcess, execFileSync, spawn } from 'node:child_process';
import { resolve } from 'node:path';
import pg from 'pg';
import { ADMIN_EMAIL, ADMIN_PASSWORD, apiTestEnv } from './env';

/**
 * Prepares the shared test database and starts the real worker:
 * 1. takes the same advisory lock as the API integration tests (no concurrent runs);
 * 2. removes identity rows from earlier runs;
 * 3. creates the e2e super administrator with the real bootstrap CLI (no hard-coded hash);
 * 4. starts the API worker (outbox relay → OTP delivery through the dev provider).
 * Returns the teardown that stops the worker and releases the lock.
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
  await client.query('DELETE FROM payment_provider_routes');
  // Payment attempts keep their provider config for life (T-PAYMENT-001): configs that have
  // attempts or webhook events are retired (renamed and disabled), the rest are deleted.
  await client.query(
    'DELETE FROM payment_provider_configs c WHERE NOT EXISTS (SELECT 1 FROM payment_attempts a WHERE a.provider_config_id = c.id) AND NOT EXISTS (SELECT 1 FROM payment_webhook_events w WHERE w.provider_config_id = c.id)',
  );
  await client.query(
    "UPDATE payment_provider_configs SET provider_key = 'retired-' || id::text, enabled = false WHERE provider_key NOT LIKE 'retired-%'",
  );
  for (const table of [
    // Memberships reference users; merchants, branches and invitations may stay.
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
  // A super administrator kept for those records gives up the e2e address for the new one.
  await client.query(
    `UPDATE users SET email = 'retired-' || id::text || '@example.test' WHERE email = $1`,
    [ADMIN_EMAIL],
  );

  // Reference data, as `pnpm db:seed` prepares it: Yemen is where the journeys build their
  // geography. Only a super administrator may activate a country through the API (D-004,
  // session 28), and the Operations journey checks that it cannot.
  await client.query(
    `UPDATE countries SET status = 'ACTIVE', updated_at = now() WHERE code = 'YE'`,
  );

  const apiDist = resolve(import.meta.dirname, '../../../api/dist');
  execFileSync(
    process.execPath,
    [resolve(apiDist, 'cli/bootstrap-admin.js'), '--email', ADMIN_EMAIL, '--name', 'E2E Admin'],
    { env: { ...process.env, ...env, BOOTSTRAP_ADMIN_PASSWORD: ADMIN_PASSWORD }, stdio: 'pipe' },
  );

  // Storage buckets for the branding journey (ADR-0022): the console uploads from its own origin.
  if (env.STORAGE_ENDPOINT) {
    execFileSync(process.execPath, [resolve(apiDist, 'cli/storage-setup.js')], {
      env: { ...process.env, ...env },
      stdio: 'pipe',
    });
  }

  const worker: ChildProcess = spawn(process.execPath, [resolve(apiDist, 'worker.main.js')], {
    // The same sandbox provider as the API under test: the worker applies its signed webhooks.
    env: { ...process.env, ...env, PAYMENT_PROVIDER: 'fake-sandbox' },
    stdio: 'ignore',
  });

  return async () => {
    await new Promise<void>((done) => {
      if (worker.exitCode !== null) return done();
      worker.once('exit', () => done());
      worker.kill('SIGTERM');
      setTimeout(() => {
        worker.kill('SIGKILL');
        done();
      }, 10_000).unref();
    });
    await client.end(); // releases the advisory lock
  };
}
