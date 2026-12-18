#!/usr/bin/env node
/**
 * Fails when `prisma/schema.prisma` no longer describes what the committed migrations create
 * (`pnpm --filter @dp/api db:drift`, run in CI).
 *
 * Creates a throwaway shadow database next to the configured one, lets `prisma migrate diff`
 * replay the migrations into it and compares the result with the schema, then drops it. The
 * configured database itself is never read or changed; only its server and credentials are used
 * (the role needs CREATEDB).
 *
 * There is no ignore list: Prisma already leaves out what it cannot express (CHECK constraints,
 * triggers, partial and expression indexes, DEFERRABLE), so every statement it prints is drift.
 *
 * Exit code: 0 in sync, 1 drift or error.
 */
import { spawnSync } from 'node:child_process';
import { existsSync } from 'node:fs';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';
import pg from 'pg';

const apiRoot = resolve(import.meta.dirname, '..');
const envFile = resolve(apiRoot, process.env.ENV_FILE ?? '../../.env');
if (existsSync(envFile)) process.loadEnvFile(envFile);

const configured = process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL;
if (!configured) {
  console.error('db:drift: set MIGRATION_DATABASE_URL (or DATABASE_URL).');
  process.exit(1);
}

const url = new URL(configured);
const suffix = `_drift_shadow_${process.pid}`;
const shadowName = `${url.pathname.slice(1).slice(0, 63 - suffix.length)}${suffix}`;
if (!/^[A-Za-z0-9_]+$/.test(shadowName)) {
  console.error('db:drift: the database name may contain only letters, digits and underscores.');
  process.exit(1);
}
const shadowUrl = new URL(url);
shadowUrl.pathname = `/${shadowName}`;
const maintenanceUrl = new URL(url);
maintenanceUrl.pathname = '/postgres';
maintenanceUrl.search = '';

const admin = new pg.Client({ connectionString: maintenanceUrl.toString() });
await admin.connect();
let exitCode = 1;
try {
  // Fails if it already exists, so this run only ever drops a database it created itself.
  await admin.query(`CREATE DATABASE "${shadowName}"`);
  try {
    const prismaCli = createRequire(import.meta.url).resolve('prisma/build/index.js');
    const diff = spawnSync(
      process.execPath,
      [
        prismaCli,
        'migrate',
        'diff',
        '--from-migrations',
        'prisma/migrations',
        '--to-schema',
        'prisma/schema.prisma',
        '--script',
        '--exit-code',
      ],
      {
        cwd: apiRoot,
        env: { ...process.env, SHADOW_DATABASE_URL: shadowUrl.toString() },
        encoding: 'utf8',
      },
    );
    // `--exit-code`: 0 empty, 2 differences, 1 error.
    if (diff.status === 0) {
      process.stdout.write('db:drift: schema.prisma matches the migrations.\n');
      exitCode = 0;
    } else if (diff.status === 2) {
      console.error(
        'db:drift: schema.prisma differs from the migrations. `prisma migrate dev` would generate:\n',
      );
      console.error(diff.stdout);
    } else {
      console.error('db:drift: prisma migrate diff failed.\n');
      console.error(diff.error?.message ?? `${diff.stdout}${diff.stderr}`);
    }
  } finally {
    await admin.query(`DROP DATABASE "${shadowName}" WITH (FORCE)`);
  }
} finally {
  await admin.end();
}
process.exitCode = exitCode;
