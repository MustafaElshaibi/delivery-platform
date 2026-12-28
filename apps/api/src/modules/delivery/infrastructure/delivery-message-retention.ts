import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Prisma } from '../../../generated/prisma/client.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  platformCutoff,
  type RetentionCount,
  type RetentionDeleted,
  type RetentionRule,
  type RetentionTarget,
  RetentionTargetRegistry,
} from '../../../platform/retention/retention-targets.js';

const CATEGORY = 'delivery_messages';

/** Holds on the order's market, country or customer, or on the courier, keep the text. */
const HELD = Prisma.sql`(
  retention_hold_active_for_order(${CATEGORY}, d.order_id)
  OR retention_hold_active(${CATEGORY}, NULL, NULL, a.courier_id))`;

const TIED_TO = Prisma.sql`
  JOIN deliveries d ON d.id = m.delivery_id
  JOIN delivery_assignments a ON a.id = m.assignment_id`;

/**
 * Text of messages between customers and couriers (T-DELIVERY-015, D-172). It is erased after the
 * period; who wrote, when, and whether it was seen are kept.
 */
@Injectable()
export class DeliveryMessageRetention implements RetentionTarget, OnModuleInit {
  readonly category = CATEGORY;

  constructor(private readonly registry: RetentionTargetRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]> {
    const cutoff = platformCutoff(rules);
    if (!cutoff) return [];
    const rows = await db.$queryRaw<{ eligible: number; held: number }[]>`
      SELECT (count(*) FILTER (WHERE NOT h.held))::int AS eligible,
             (count(*) FILTER (WHERE h.held))::int AS held
        FROM delivery_messages m
        ${TIED_TO}
       CROSS JOIN LATERAL (SELECT ${HELD} AS held) h
       WHERE m.erased_at IS NULL AND m.created_at < ${cutoff}::timestamptz`;
    return [{ marketId: null, eligible: rows[0]?.eligible ?? 0, held: rows[0]?.held ?? 0 }];
  }

  async deleteBatch(
    rules: readonly RetentionRule[],
    limit: number,
    tx: TransactionClient,
  ): Promise<RetentionDeleted[]> {
    const cutoff = platformCutoff(rules);
    if (!cutoff) return [];
    const rows = await tx.$queryRaw<{ deleted: number }[]>`
      WITH doomed AS (
        SELECT m.id
          FROM delivery_messages m
          ${TIED_TO}
         WHERE m.erased_at IS NULL AND m.created_at < ${cutoff}::timestamptz AND NOT ${HELD}
         ORDER BY m.created_at
         LIMIT ${limit}
           FOR UPDATE OF m SKIP LOCKED),
      erased AS (
        UPDATE delivery_messages SET body = NULL, erased_at = now()
         WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT count(*)::int AS deleted FROM erased`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}
