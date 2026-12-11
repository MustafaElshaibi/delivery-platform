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
 * Payment webhook payloads (D-023, ADR-0036 §3.6). The projection is erased (set to NULL) after
 * the period; the event row, its hash and its outcome are kept as long as financial records.
 * Only finished events (PROCESSED, IGNORED, DEAD) are erased: evidence that may still move money
 * is never erased before it is handled. Events carry no market, so the platform period applies to all of them.
 */
@Injectable()
export class WebhookPayloadRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'payment_webhook_payloads';

  constructor(private readonly registry: RetentionTargetRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  private cutoff(rules: readonly RetentionRule[]): Date | null {
    return rules.find((r) => r.marketId === null)?.cutoff ?? null;
  }

  async count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]> {
    const cutoff = this.cutoff(rules);
    if (!cutoff) return [];
    const rows = await db.$queryRaw<{ eligible: number; held: number }[]>`
      SELECT (count(*) FILTER (WHERE NOT h.held))::int AS eligible,
             (count(*) FILTER (WHERE h.held))::int AS held
        FROM payment_webhook_events e
       CROSS JOIN LATERAL (
             SELECT retention_hold_active(${this.category}, NULL, NULL, NULL) AS held) h
       WHERE e.payload IS NOT NULL AND e.status IN ('PROCESSED', 'IGNORED', 'DEAD')
         AND e.received_at < ${cutoff}::timestamptz`;
    return [{ marketId: null, eligible: rows[0]?.eligible ?? 0, held: rows[0]?.held ?? 0 }];
  }

  async deleteBatch(
    rules: readonly RetentionRule[],
    limit: number,
    tx: TransactionClient,
  ): Promise<RetentionDeleted[]> {
    const cutoff = this.cutoff(rules);
    if (!cutoff) return [];
    const rows = await tx.$queryRaw<{ deleted: number }[]>`
      WITH doomed AS (
        SELECT id FROM payment_webhook_events
         WHERE payload IS NOT NULL AND status IN ('PROCESSED', 'IGNORED', 'DEAD')
           AND received_at < ${cutoff}::timestamptz
           AND NOT retention_hold_active(${this.category}, NULL, NULL, NULL)
         ORDER BY received_at
         LIMIT ${limit}
           FOR UPDATE SKIP LOCKED),
      erased AS (
        UPDATE payment_webhook_events SET payload = NULL, updated_at = now()
         WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT count(*)::int AS deleted FROM erased`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}
