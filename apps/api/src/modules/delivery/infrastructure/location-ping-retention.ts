import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  type RetentionCount,
  type RetentionDeleted,
  type RetentionRule,
  type RetentionTarget,
  RetentionTargetRegistry,
} from '../../../platform/retention/retention-targets.js';

/**
 * Raw courier GPS pings (D-023, T-DELIVERY-002). Age is the server's `received_at`, never the
 * device clock. A ping follows the period and holds of its courier's current market; delivery
 * records are not touched, and the latest position has its own rule (LatestPositionRetention).
 */
@Injectable()
export class LocationPingRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'courier_location_pings';

  constructor(private readonly registry: RetentionTargetRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]> {
    const { markets, countries, cutoffs, newest } = columns(rules);
    return db.$queryRaw<RetentionCount[]>`
      SELECT r.market_id AS "marketId",
             (count(*) FILTER (WHERE NOT h.held))::int AS eligible,
             (count(*) FILTER (WHERE h.held))::int AS held
        FROM courier_location_pings p
        LEFT JOIN courier_profiles c ON c.user_id = p.courier_id
        JOIN unnest(${markets}::uuid[], ${countries}::text[], ${cutoffs}::timestamptz[])
             AS r(market_id, country_code, cutoff)
          ON r.market_id IS NOT DISTINCT FROM c.market_id
       CROSS JOIN LATERAL (
             SELECT retention_hold_active(
                      ${this.category}, r.country_code, r.market_id, p.courier_id) AS held) h
       WHERE p.received_at < ${newest}::timestamptz
         AND p.received_at < r.cutoff
       GROUP BY r.market_id`;
  }

  deleteBatch(
    rules: readonly RetentionRule[],
    limit: number,
    tx: TransactionClient,
  ): Promise<RetentionDeleted[]> {
    const { markets, countries, cutoffs, newest } = columns(rules);
    return tx.$queryRaw<RetentionDeleted[]>`
      WITH doomed AS (
        SELECT p.id, r.market_id
          FROM courier_location_pings p
          LEFT JOIN courier_profiles c ON c.user_id = p.courier_id
          JOIN unnest(${markets}::uuid[], ${countries}::text[], ${cutoffs}::timestamptz[])
               AS r(market_id, country_code, cutoff)
            ON r.market_id IS NOT DISTINCT FROM c.market_id
         WHERE p.received_at < ${newest}::timestamptz
           AND p.received_at < r.cutoff
           AND NOT retention_hold_active(
                 ${this.category}, r.country_code, r.market_id, p.courier_id)
         ORDER BY p.received_at
         LIMIT ${limit}
           FOR UPDATE OF p SKIP LOCKED),
      gone AS (
        DELETE FROM courier_location_pings WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT d.market_id AS "marketId", count(*)::int AS deleted
        FROM doomed d JOIN gone USING (id)
       GROUP BY d.market_id`;
  }
}

/** The rules as parallel arrays; `newest` bounds the scan so the received_at index is used. */
function columns(rules: readonly RetentionRule[]) {
  return {
    markets: rules.map((r) => r.marketId),
    countries: rules.map((r) => r.countryCode),
    cutoffs: rules.map((r) => r.cutoff.toISOString()),
    newest: new Date(Math.max(...rules.map((r) => r.cutoff.getTime()))).toISOString(),
  };
}
