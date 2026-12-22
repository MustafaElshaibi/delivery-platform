import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import {
  platformCutoff,
  type RetentionCount,
  type RetentionDeleted,
  type RetentionRule,
  type RetentionTarget,
  RetentionTargetRegistry,
} from '../../../platform/retention/retention-targets.js';

/**
 * Notification content (D-023): after the period `data` is erased and the row is no longer
 * listed. Its type, recipient, times and push results are kept. Push delivery rows hold no
 * content and no address, so nothing is erased there.
 */
@Injectable()
export class NotificationPayloadRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'notification_payloads';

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
        FROM notifications n
       CROSS JOIN LATERAL (
             SELECT retention_hold_active_unplaced(${this.category}, n.user_id) AS held) h
       WHERE n.erased_at IS NULL AND n.created_at < ${cutoff}::timestamptz`;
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
        SELECT id FROM notifications
         WHERE erased_at IS NULL AND created_at < ${cutoff}::timestamptz
           AND NOT retention_hold_active_unplaced(${this.category}, user_id)
         ORDER BY created_at
         LIMIT ${limit}
           FOR UPDATE SKIP LOCKED),
      erased AS (
        UPDATE notifications SET data = '{}'::jsonb, erased_at = now()
         WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT count(*)::int AS deleted FROM erased`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}
