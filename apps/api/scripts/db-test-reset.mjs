#!/usr/bin/env node
/**
 * Recreates the TEST database empty and applies every migration (`pnpm --filter @dp/api
 * db:test:reset`). Integration runs leave rows behind, many of them in append-only tables that
 * triggers protect on purpose, so the database is dropped and created again rather than cleaned.
 *
 * Reads ../../.env.test (ENV_FILE overrides), never .env. Refuses, before connecting:
 *  - when NODE_ENV is production;
 *  - unless every configured database name contains `_test` and both URLs name the same one.
 * Refuses too while an integration run holds its lock on that database.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import pg from 'pg';

const apiRoot = resolve(import.meta.dirname, '..');
const envFile = resolve(apiRoot, process.env.ENV_FILE ?? '../../.env.test');
if (existsSync(envFile)) process.loadEnvFile(envFile);

function refuse(reason) {
  console.error(`db:test:reset: refused. ${reason}`);
  process.exit(1);
}

if (process.env.NODE_ENV === 'production') refuse('NODE_ENV is production.');
const urls = [process.env.MIGRATION_DATABASE_URL, process.env.DATABASE_URL]
  .filter(Boolean)
  .map((value) => new URL(value));
if (urls.length === 0) refuse('Set MIGRATION_DATABASE_URL (or DATABASE_URL).');
const names = urls.map((url) => decodeURIComponent(url.pathname.slice(1)));
const name = names[0];
if (!names.every((n) => n.includes('_test'))) {
  refuse(`Only a database with "_test" in its name can be reset, not "${names.join('", "')}".`);
}
if (!names.every((n) => n === name))
  refuse('DATABASE_URL and MIGRATION_DATABASE_URL name different databases.');
if (!/^[A-Za-z0-9_]+$/.test(name))
  refuse('The database name may contain only letters, digits and underscores.');

const target = urls[0];
target.search = '';
const maintenance = new URL(target);
maintenance.pathname = '/postgres';

const admin = new pg.Client({ connectionString: maintenance.toString() });
await admin.connect();
try {
  const existing = await admin.query(
    'SELECT pg_get_userbyid(datdba) AS owner FROM pg_database WHERE datname = $1',
    [name],
  );
  const owner = existing.rows[0]?.owner ?? decodeURIComponent(target.username);
  if (existing.rows.length > 0) {
    // The lock test/integration/global-setup.ts holds for a whole run.
    const probe = new pg.Client({ connectionString: target.toString() });
    await probe.connect();
    const lock = await probe.query(
      "SELECT pg_try_advisory_lock(hashtext('dp-integration-tests')) AS free",
    );
    await probe.end();
    if (!lock.rows[0].free) refuse(`An integration test run is using "${name}".`);
    await admin.query(`DROP DATABASE "${name}" WITH (FORCE)`);
  }
  await admin.query(`CREATE DATABASE "${name}" OWNER "${owner.replaceAll('"', '""')}"`);
} finally {
  await admin.end();
}

const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
const deploy = spawnSync(process.execPath, [prismaCli, 'migrate', 'deploy'], {
  cwd: apiRoot,
  env: { ...process.env, ENV_FILE: envFile },
  stdio: 'inherit',
});
if (deploy.status !== 0) {
  console.error(`db:test:reset: "${name}" was recreated but the migrations failed.`);
  process.exit(1);
}
process.stdout.write(`db:test:reset: "${name}" is empty and migrated.\n`);
