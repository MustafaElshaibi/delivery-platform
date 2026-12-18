import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import { defineConfig } from 'prisma/config';

// Prisma 7 does not load .env automatically. Load the repo-root env file when present.
// ENV_FILE lets scripts target a different file (e.g. ../../.env.test for the test database).
// In CI/production, variables come from the real environment and no file is needed.
const envFile = resolve(import.meta.dirname, process.env.ENV_FILE ?? '../../.env');
if (existsSync(envFile)) {
  process.loadEnvFile(envFile);
}

export default defineConfig({
  schema: 'prisma/schema.prisma',
  migrations: {
    path: 'prisma/migrations',
    seed: 'node --experimental-strip-types prisma/seed.ts',
  },
  // Not `env('DATABASE_URL')`: that helper throws when the variable is missing, which would break
  // `prisma generate` in Docker/CI builds where no database exists. Migrate commands still fail
  // with a clear error if the URL is absent.
  // Migrations run as the schema-owner role (MIGRATION_DATABASE_URL); the API/worker use the
  // restricted runtime role (DATABASE_URL). See docs/adr/0007-database-roles.md.
  datasource: {
    url: process.env.MIGRATION_DATABASE_URL ?? process.env.DATABASE_URL,
    // Set only by scripts/db-drift.mjs: the throwaway database the migrations are replayed into.
    shadowDatabaseUrl: process.env.SHADOW_DATABASE_URL,
  },
});
