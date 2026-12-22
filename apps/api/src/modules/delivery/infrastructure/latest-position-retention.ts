import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  type RetentionCount,
  type RetentionDeleted,
  type RetentionRule,
  type RetentionTarget,
  RetentionTargetRegistry,
} from '../../../platform/retention/retention-targets.js';

/** A position nothing needs: the courier is off duty and no delivery or goods are with them. */
const UNNEEDED = Prisma.sql`
  c.availability = 'OFFLINE'
  AND NOT EXISTS (SELECT 1 FROM delivery_assignments a
                   WHERE a.courier_id = l.courier_id AND a.status = 'ACTIVE')
  AND NOT EXISTS (SELECT 1 FROM deliveries d
                   WHERE d.courier_id = l.courier_id
                     AND d.status IN ('ASSIGNED', 'AT_STORE', 'PICKED_UP', 'EN_ROUTE'))`;

/**
 * The latest courier position (D-023): removed once it is no longer needed and older than the
 * period, by the server's `received_at`. Live tracking and dispatch only read positions of
 * couriers on duty or on a delivery, and the next report creates the row again.
 */
@Injectable()
export class LatestPositionRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'courier_latest_positions';

  constructor(private readonly registry: RetentionTargetRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]> {
    return db.$queryRaw<RetentionCount[]>`
      SELECT r.market_id AS "marketId",
             (count(*) FILTER (WHERE NOT h.held))::int AS eligible,
             (count(*) FILTER (WHERE h.held))::int AS held
        FROM courier_locations l
        JOIN courier_profiles c ON c.user_id = l.courier_id
        JOIN ${periods(rules)} ON r.market_id = c.market_id
       CROSS JOIN LATERAL (
             SELECT retention_hold_active(
                      ${this.category}, r.country_code, r.market_id, l.courier_id) AS held) h
       WHERE l.received_at < r.cutoff AND ${UNNEEDED}
       GROUP BY r.market_id`;
  }

  deleteBatch(
    rules: readonly RetentionRule[],
    limit: number,
    tx: TransactionClient,
  ): Promise<RetentionDeleted[]> {
    // Only the position is locked: going on duty or taking a delivery never waits for a purge.
    return tx.$queryRaw<RetentionDeleted[]>`
      WITH doomed AS (
        SELECT l.courier_id, r.market_id
          FROM courier_locations l
          JOIN courier_profiles c ON c.user_id = l.courier_id
          JOIN ${periods(rules)} ON r.market_id = c.market_id
         WHERE l.received_at < r.cutoff AND ${UNNEEDED}
           AND NOT retention_hold_active(
                 ${this.category}, r.country_code, r.market_id, l.courier_id)
         LIMIT ${limit}
           FOR UPDATE OF l SKIP LOCKED),
      gone AS (
        DELETE FROM courier_locations
         WHERE courier_id IN (SELECT courier_id FROM doomed) RETURNING courier_id)
      SELECT d.market_id AS "marketId", count(*)::int AS deleted
        FROM doomed d JOIN gone USING (courier_id)
       GROUP BY d.market_id`;
  }
}

/** The market periods as a table `r(market_id, country_code, cutoff)`. */
function periods(rules: readonly RetentionRule[]) {
  return Prisma.sql`unnest(${rules.map((r) => r.marketId)}::uuid[],
    ${rules.map((r) => r.countryCode)}::text[],
    ${rules.map((r) => r.cutoff.toISOString())}::timestamptz[])
    AS r(market_id, country_code, cutoff)`;
}
