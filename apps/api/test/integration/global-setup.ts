import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { parseEnv } from 'node:util';
import pg from 'pg';

const LOCK_NAME = 'dp-integration-tests';
/** Above this the run prints how to reset. A freshly migrated database is about 25 MB. */
const WARN_DATABASE_MB = Number(process.env.TEST_DB_WARN_MB ?? 200);

/**
 * Integration tests share one test database and Redis DB. Two concurrent runs (a second
 * terminal, a clean clone, an IDE runner) would delete each other's rows and produce misleading
 * failures, so a run holds a PostgreSQL session advisory lock and the second run fails fast.
 *
 * Self-contained on purpose: Jest loads globalSetup through native Node ESM, where the test
 * moduleNameMapper (`.js` → `.ts`) does not apply.
 */
export default async function globalSetup(): Promise<void> {
  const envPath = resolve(import.meta.dirname, '../../../../.env.test');
  const fileEnv = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const connectionString = process.env.DATABASE_URL ?? fileEnv.DATABASE_URL;
  if (!connectionString) {
    throw new Error('DATABASE_URL is not set (create .env.test from .env.test.example)');
  }
  const client = new pg.Client({ connectionString });
  await client.connect();
  const result = await client.query<{ locked: boolean }>(
    'SELECT pg_try_advisory_lock(hashtext($1)) AS locked',
    [LOCK_NAME],
  );
  if (!result.rows[0]?.locked) {
    await client.end();
    throw new Error(
      'Another integration test run is using the test database (advisory lock held). ' +
        'Wait for it to finish; never run two integration runs against the same .env.test.',
    );
  }
  await warnWhenLarge(client);
  // Reference data, prepared as `pnpm db:seed` does for development: Yemen is the launch country
  // every suite builds its geography in. Activating a country through the API needs a super
  // administrator (D-004, session 28); geo.int-spec.ts tests that path on other countries.
  await client.query(
    `UPDATE countries SET status = 'ACTIVE', updated_at = now() WHERE code = 'YE'`,
  );
  (globalThis as { __dpIntegrationLock?: pg.Client }).__dpIntegrationLock = client;
}

/**
 * Runs leave rows behind and the append-only tables cannot be cleared, so the database only grows:
 * whole-table work (retention, reports) slows down and old pending events get delivered first.
 * Says so, and nothing more: the reset is the developer's decision.
 */
async function warnWhenLarge(client: pg.Client): Promise<void> {
  const { rows } = await client.query<{ name: string; mb: number }>(
    `SELECT current_database() AS name,
            (pg_database_size(current_database()) / 1048576)::int AS mb`,
  );
  const { name, mb } = rows[0]!;
  if (mb < WARN_DATABASE_MB) return;
  process.stderr.write(
    `\nThe test database "${name}" has grown to ${mb} MB (warning from ${WARN_DATABASE_MB} MB). ` +
      'Slow or timing-dependent failures are likely; recreate it with ' +
      '`pnpm --filter @dp/api db:test:reset` (TEST_DB_WARN_MB changes the threshold).\n\n',
  );
}
