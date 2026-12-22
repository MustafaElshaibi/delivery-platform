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
 * Phone numbers and email addresses that codes were sent to (D-023): after the period the
 * challenge's address and code hash are erased; its purpose, channel, times and send result are
 * kept. Message delivery attempts hold no address and no content.
 */
@Injectable()
export class MessageAddressRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'message_addresses';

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
        FROM verification_challenges c
       CROSS JOIN LATERAL (
             SELECT retention_hold_active_unplaced(${this.category}, c.user_id) AS held) h
       WHERE c.target <> '' AND c.created_at < ${cutoff}::timestamptz`;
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
        SELECT id FROM verification_challenges
         WHERE target <> '' AND created_at < ${cutoff}::timestamptz
           AND NOT retention_hold_active_unplaced(${this.category}, user_id)
         ORDER BY created_at
         LIMIT ${limit}
           FOR UPDATE SKIP LOCKED),
      erased AS (
        UPDATE verification_challenges SET target = '', code_hash = NULL
         WHERE id IN (SELECT id FROM doomed) RETURNING id)
      SELECT count(*)::int AS deleted FROM erased`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}
