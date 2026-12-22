import { parseEnv } from 'node:util';
import { existsSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

/** A connection as the schema owner of the test database (never the runtime role). */
export async function withOwner<T>(work: (db: pg.Client) => Promise<T>): Promise<T> {
  const envPath = resolve(import.meta.dirname, '../../../../.env.test');
  const file = existsSync(envPath) ? parseEnv(readFileSync(envPath, 'utf8')) : {};
  const db = new pg.Client({
    connectionString: process.env.MIGRATION_DATABASE_URL ?? file.MIGRATION_DATABASE_URL,
  });
  await db.connect();
  try {
    return await work(db);
  } finally {
    await db.end();
  }
}

/**
 * Back to a database nobody held or confirmed. The rows are facts that no role deletes, so the
 * triggers are switched off; a suite that leaves a confirmation behind would hold later suites.
 */
export async function resetOutgoingMoney(): Promise<void> {
  await withOwner(async (db) => {
    await db.query('BEGIN');
    await db.query("SET LOCAL session_replication_role = 'replica'");
    await db.query('DELETE FROM confirmed_database_identities');
    await db.query('DELETE FROM outgoing_money_holds');
    await db.query('DELETE FROM outgoing_money_release_proposals');
    await db.query('DELETE FROM settlement_payout_held_sends');
    await db.query('COMMIT');
  });
}
