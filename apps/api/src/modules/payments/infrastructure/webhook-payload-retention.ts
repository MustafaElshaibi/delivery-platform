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

const CATEGORY = 'payment_webhook_payloads';

/**
 * Payment webhook payloads (D-023, ADR-0036 §3.6). The projection is erased (set to NULL) after
 * the period; the event row, its hash and its outcome are kept as long as financial records.
 * Only finished events (PROCESSED, IGNORED, DEAD) are erased: evidence that may still move money
 * is never erased before it is handled, and neither is evidence of an unresolved reconciliation
 * case (about the event itself, or about the payment it belongs to).
 *
 * The period is the platform's. Holds follow the market of the attempt or refund the event was
 * matched to, and the customer of its order; an event matched to neither is kept by any market
 * or country hold.
 */
@Injectable()
export class WebhookPayloadRetention implements RetentionTarget, OnModuleInit {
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
        FROM payment_webhook_events e
        ${tiedTo(rules)}
       CROSS JOIN LATERAL (SELECT ${KEPT} AS held) h
       WHERE e.payload IS NOT NULL AND e.status IN ('PROCESSED', 'IGNORED', 'DEAD')
         AND e.received_at < ${cutoff}::timestamptz`;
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
        SELECT e.id
          FROM payment_webhook_events e
          ${tiedTo(rules)}
         WHERE e.payload IS NOT NULL AND e.status IN ('PROCESSED', 'IGNORED', 'DEAD')
           AND e.received_at < ${cutoff}::timestamptz
           AND NOT ${KEPT}
         ORDER BY e.received_at
         LIMIT ${limit}
           FOR UPDATE OF e SKIP LOCKED),
      erased AS (
        UPDATE payment_webhook_events SET payload = NULL, updated_at = now()
         WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT count(*)::int AS deleted FROM erased`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}

/** The attempt or refund of event `e`, its order, and that market's country from the rules. */
function tiedTo(rules: readonly RetentionRule[]) {
  return Prisma.sql`
    LEFT JOIN payment_attempts a ON a.id = e.related_attempt_id
    LEFT JOIN refunds f ON f.id = e.related_refund_id
    LEFT JOIN orders o ON o.id = COALESCE(a.order_id, f.order_id)
    LEFT JOIN unnest(${rules.map((r) => r.marketId)}::uuid[],
                     ${rules.map((r) => r.countryCode)}::text[]) AS r(market_id, country_code)
      ON r.market_id = COALESCE(a.market_id, f.market_id)`;
}

/** Kept although past the period: a legal hold, or an unresolved reconciliation case. */
const KEPT = Prisma.sql`(
  CASE WHEN COALESCE(a.market_id, f.market_id) IS NULL
       THEN retention_hold_active_unplaced(${CATEGORY}, o.customer_id)
       ELSE retention_hold_active(
              ${CATEGORY}, r.country_code, COALESCE(a.market_id, f.market_id), o.customer_id)
  END
  OR EXISTS (SELECT 1 FROM payment_reconciliation_cases c
              WHERE c.status <> 'RESOLVED'
                AND ((c.subject_type = 'WEBHOOK_EVENT' AND c.subject_id = e.id)
                     OR c.payment_id = COALESCE(a.payment_id, f.payment_id))))`;
