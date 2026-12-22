import pg from 'pg';

/**
 * Runs `work` while a market has no country, as rows older than `markets_country_required` may.
 * Only the schema owner can make one; the market gets its country back afterwards.
 */
export async function withoutCountry(marketId: string, work: () => Promise<void>): Promise<void> {
  const owner = new pg.Client({ connectionString: process.env.MIGRATION_DATABASE_URL });
  await owner.connect();
  const set = async (country: string | null) => {
    await owner.query('BEGIN');
    await owner.query('ALTER TABLE markets DROP CONSTRAINT "markets_country_required"');
    await owner.query("SET LOCAL session_replication_role = 'replica'");
    await owner.query('UPDATE markets SET country_code = $2 WHERE id = $1', [marketId, country]);
    await owner.query(
      'ALTER TABLE markets ADD CONSTRAINT "markets_country_required" CHECK ("country_code" IS NOT NULL) NOT VALID',
    );
    await owner.query('COMMIT');
  };
  try {
    const found = await owner.query<{ country_code: string }>(
      'SELECT country_code FROM markets WHERE id = $1',
      [marketId],
    );
    await set(null);
    try {
      await work();
    } finally {
      await set(found.rows[0]!.country_code);
    }
  } finally {
    await owner.end();
  }
}
