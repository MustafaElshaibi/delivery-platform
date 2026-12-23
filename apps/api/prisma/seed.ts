// Development seed: the Aden launch market (D-004, T-GEO-007).
//
// Policy (docs/database-erd.md §Seeds): development and test reference data only, idempotent, and
// every commercial value is a marked fixture. Production values (fees, commissions, cash limits)
// are entered by Operations and Finance in the Admin Dashboard, never seeded. Refuses to run in
// production; staging needs SEED_ALLOW_STAGING=true. Creates no accounts and no passwords.
//
// Runs with plain `pg` and SQL (node --experimental-strip-types loads no generated Prisma client),
// as the runtime role (DATABASE_URL), like the API.
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';

const envFile = resolve(import.meta.dirname, process.env.ENV_FILE ?? '../../.env');
if (!process.env.DATABASE_URL && existsSync(envFile)) process.loadEnvFile(envFile);

const environment = process.env.NODE_ENV ?? '';
const allowed =
  environment === 'development' ||
  environment === 'test' ||
  (environment === 'staging' && process.env.SEED_ALLOW_STAGING === 'true');
if (!allowed) {
  console.error(
    `[seed] Refused: NODE_ENV=${environment || '(unset)'}. The Aden seed holds fixture values and ` +
      'runs only in development or test (staging with SEED_ALLOW_STAGING=true).',
  );
  process.exit(1);
}
if (!process.env.DATABASE_URL) {
  console.error('[seed] DATABASE_URL is not set.');
  process.exit(1);
}

/** Development fixtures, clearly not commercial approvals (D-011, D-012). */
const FIXTURE = {
  deliveryFeeMinor: 50000n, // 500.00 YER
  commissionRateBps: 1000, // 10 %
  categoryCommissionBps: { RESTAURANT: 1000, GROCERY: 500 }, // evaluation examples (D-011)
  courierPayoutMinor: 60000n, // 600.00 YER per delivery
  cashLimit: { limit: { amountMinor: '20000000', currency: 'YER' } }, // 200,000.00 YER
};
const NOTE = 'Development fixture (seed); never a production value';

/** Crater, Khormaksar and Al-Mualla, roughly (development coverage only). */
const ADEN_ZONE = {
  type: 'Polygon',
  coordinates: [
    [
      [44.98, 12.76],
      [45.06, 12.76],
      [45.06, 12.85],
      [44.98, 12.85],
      [44.98, 12.76],
    ],
  ],
};

const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
await db.connect();
const done: string[] = [];
try {
  await db.query('BEGIN');

  // Country and region.
  await db.query(`UPDATE countries SET status = 'ACTIVE', updated_at = now() WHERE code = 'YE'`);
  await db.query(
    `INSERT INTO regions (id, country_code, code, name_en, name_ar, status, updated_at)
     VALUES (gen_random_uuid(), 'YE', 'aden', 'Aden', 'عدن', 'ACTIVE', now())
     ON CONFLICT (country_code, code) DO UPDATE SET status = 'ACTIVE', updated_at = now()`,
  );
  const region = (
    await db.query(`SELECT id FROM regions WHERE country_code = 'YE' AND code = 'aden'`)
  ).rows[0].id as string;

  // Market (created inactive, configured, then activated).
  await db.query(
    `INSERT INTO markets (id, code, name, currency_code, country_code, cash_rounding_minor, status, updated_at)
     VALUES (gen_random_uuid(), 'aden-yer', 'Aden (YER)', 'YER', 'YE', 100, 'INACTIVE', now())
     ON CONFLICT (code) DO NOTHING`,
  );
  const market = (
    await db.query(`SELECT id, currency_code, country_code FROM markets WHERE code = 'aden-yer'`)
  ).rows[0] as { id: string; currency_code: string; country_code: string | null };
  if (market.currency_code !== 'YER' || market.country_code !== 'YE') {
    throw new Error('market aden-yer exists with another currency or country; not touching it');
  }

  // Default pricing and courier pay fixtures, only when no current market-scope rule exists.
  for (const table of ['pricing_rules', 'commission_rules', 'courier_payout_rules'] as const) {
    const current = await db.query(
      `SELECT 1 FROM ${table}
        WHERE market_id = $1 AND scope = 'MARKET' AND scope_id = $1 AND valid_from <= now()
          AND (valid_until IS NULL OR valid_until > now())
        LIMIT 1`,
      [market.id],
    );
    if (current.rowCount) continue;
    const next = (
      await db.query(
        `SELECT coalesce(max(version), 0) + 1 AS v FROM ${table} WHERE scope = 'MARKET' AND scope_id = $1`,
        [market.id],
      )
    ).rows[0].v as number;
    if (table === 'pricing_rules') {
      await db.query(
        `INSERT INTO pricing_rules (id, market_id, scope, scope_id, version, delivery_fee_minor, fixture, note)
         VALUES (gen_random_uuid(), $1, 'MARKET', $1, $2, $3, true, $4)`,
        [market.id, next, FIXTURE.deliveryFeeMinor.toString(), NOTE],
      );
    } else if (table === 'courier_payout_rules') {
      await db.query(
        `INSERT INTO courier_payout_rules (id, market_id, scope, scope_id, version, strategy, base_minor, fixture, note)
         VALUES (gen_random_uuid(), $1, 'MARKET', $1, $2, 'FIXED', $3, true, $4)`,
        [market.id, next, FIXTURE.courierPayoutMinor.toString(), NOTE],
      );
    } else {
      await db.query(
        `INSERT INTO commission_rules (id, market_id, scope, scope_id, version, strategy, rate_bps, fixture, note)
         VALUES (gen_random_uuid(), $1, 'MARKET', $1, $2, 'PERCENTAGE', $3, true, $4)`,
        [market.id, next, FIXTURE.commissionRateBps, NOTE],
      );
    }
    done.push(`${table} v${next}`);
  }

  // Category commission fixtures, only when the category never had a rule.
  for (const [kind, bps] of Object.entries(FIXTURE.categoryCommissionBps)) {
    const added = await db.query(
      `INSERT INTO commission_rules (id, market_id, scope, scope_id, store_kind, version, strategy, rate_bps, fixture, note)
       SELECT gen_random_uuid(), $1, 'CATEGORY', $1, $2::text, 1, 'PERCENTAGE', $3, true, $4
        WHERE NOT EXISTS (SELECT 1 FROM commission_rules
                           WHERE market_id = $1 AND scope = 'CATEGORY' AND store_kind = $2::text)`,
      [market.id, kind, bps, NOTE],
    );
    if (added.rowCount) done.push(`commission_rules ${kind} v1`);
  }

  // Courier cash limit (append-only history: a new revision only when the value differs).
  // jsonb reorders keys, so the database compares the values.
  const latest = (
    await db.query(
      `SELECT revision, value IS NOT DISTINCT FROM $2::jsonb AS same FROM policy_revisions
        WHERE key = 'courier.cash_limit' AND scope = 'MARKET' AND subject_id = $1
        ORDER BY revision DESC LIMIT 1`,
      [market.id, JSON.stringify(FIXTURE.cashLimit)],
    )
  ).rows[0] as { revision: number; same: boolean } | undefined;
  if (!latest?.same) {
    await db.query(
      `INSERT INTO policy_revisions (id, key, scope, subject_id, market_id, revision, value, reason)
       VALUES (gen_random_uuid(), 'courier.cash_limit', 'MARKET', $1, $1, $2, $3::jsonb, $4)`,
      [market.id, (latest?.revision ?? 0) + 1, JSON.stringify(FIXTURE.cashLimit), NOTE],
    );
    done.push('courier cash limit');
  }
  await db.query(`UPDATE markets SET status = 'ACTIVE', updated_at = now() WHERE id = $1`, [
    market.id,
  ]);

  // Store types the development market offers (D-068). Only when never set: an administrator's
  // later switch is not undone.
  const offered = await db.query(
    `INSERT INTO store_type_markets (store_type_id, market_id, enabled)
     SELECT id, $1, true FROM store_types WHERE code IN ('RESTAURANT', 'GROCERY')
     ON CONFLICT (store_type_id, market_id) DO NOTHING`,
    [market.id],
  );
  if (offered.rowCount) done.push('store types');

  // City and its development zone.
  await db.query(
    `INSERT INTO cities (id, code, name_ar, name_en, timezone, status, market_id, region_id, updated_at)
     VALUES (gen_random_uuid(), 'aden', 'عدن', 'Aden', 'Asia/Aden', 'ACTIVE', $1, $2, now())
     ON CONFLICT (code) DO NOTHING`,
    [market.id, region],
  );
  const city = (await db.query(`SELECT id, market_id FROM cities WHERE code = 'aden'`)).rows[0] as {
    id: string;
    market_id: string | null;
  };
  if (city.market_id !== market.id) {
    throw new Error('city aden belongs to another market; not touching it');
  }
  await db.query(
    `UPDATE cities SET status = 'ACTIVE', region_id = coalesce(region_id, $2), updated_at = now()
      WHERE id = $1`,
    [city.id, region],
  );
  const zone = await db.query(
    `SELECT 1 FROM service_areas WHERE city_id = $1 AND name = 'Crater, Khormaksar, Al-Mualla (dev)'`,
    [city.id],
  );
  if (!zone.rowCount) {
    await db.query(
      `INSERT INTO service_areas (city_id, name, boundary, status)
       VALUES ($1, 'Crater, Khormaksar, Al-Mualla (dev)',
               extensions.ST_Multi(extensions.ST_SetSRID(extensions.ST_GeomFromGeoJSON($2), 4326))::extensions.geography,
               'ACTIVE')`,
      [city.id, JSON.stringify(ADEN_ZONE)],
    );
    done.push('Aden development zone');
  }

  await db.query(
    `INSERT INTO audit_logs (id, actor_type, action, resource_type, resource_id, metadata)
     VALUES (gen_random_uuid(), 'SYSTEM', 'seed.aden_development', 'market', $1, $2::jsonb)`,
    [market.id, JSON.stringify({ environment, created: done })],
  );
  await db.query('COMMIT');
  process.stdout.write(
    `[seed] Aden market ready (aden-yer, city aden).${done.length ? ` Added: ${done.join(', ')}.` : ' Nothing to add.'}\n`,
  );
} catch (error) {
  await db.query('ROLLBACK');
  console.error('[seed] Failed:', (error as Error).message);
  process.exitCode = 1;
} finally {
  await db.end();
}
