import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../database/prisma.service.js';
import {
  platformCutoff,
  type RetentionCount,
  type RetentionDeleted,
  type RetentionRule,
  type RetentionTarget,
  RetentionTargetRegistry,
} from '../retention/retention-targets.js';

/**
 * Audit rows (D-023, ADR-0029). The application cannot delete them: this calls the one database
 * function that can, and that function decides which rows may go (account security events and
 * profile views only; never held rows or accounts with an open case; never under 365 days).
 */
@Injectable()
export class AuditLogRetention implements RetentionTarget, OnModuleInit {
  readonly category = 'audit_logs';

  constructor(private readonly registry: RetentionTargetRegistry) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]> {
    const cutoff = platformCutoff(rules);
    if (!cutoff) return [];
    const rows = await db.$queryRaw<{ eligible: number; held: number }[]>`
      SELECT eligible::int AS eligible, held::int AS held
        FROM count_audit_log_purge(${cutoff}::timestamptz)`;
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
      SELECT purge_audit_log_batch(${cutoff}::timestamptz, ${limit}::int)::int AS deleted`;
    return [{ marketId: null, deleted: rows[0]?.deleted ?? 0 }];
  }
}
