import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../database/prisma.service.js';

/** Data categories that have a retention period and a purge (D-023; ADR-0029). */
export const RETENTION_CATEGORIES = [
  'courier_location_pings',
  'payment_webhook_payloads',
  'notification_payloads',
  'message_addresses',
  'delivery_messages',
  'courier_latest_positions',
  'audit_logs',
] as const;
export type RetentionCategory = (typeof RETENTION_CATEGORIES)[number];

/** The period of one market; marketId null covers rows that belong to no market. */
export interface RetentionRule {
  marketId: string | null;
  countryCode: string | null;
  /** Rows received before this instant are past their period. */
  cutoff: Date;
}

/** The cutoff of rows that belong to no market (platform-wide periods). */
export function platformCutoff(rules: readonly RetentionRule[]): Date | null {
  return rules.find((r) => r.marketId === null)?.cutoff ?? null;
}

export interface RetentionCount {
  marketId: string | null;
  /** Past the period and not held. */
  eligible: number;
  /** Past the period, kept by a legal hold (for audit rows, also by an open case). */
  held: number;
}

export interface RetentionDeleted {
  marketId: string | null;
  deleted: number;
}

/**
 * A purgeable data set, implemented by the module that owns the table. Both methods must use the
 * same predicate, and must exclude held rows with the SQL function `retention_hold_active`
 * inside the statement itself. `deleteBatch` runs in the caller's transaction and must be safe
 * to run concurrently (FOR UPDATE SKIP LOCKED).
 */
export interface RetentionTarget {
  readonly category: RetentionCategory;
  count(rules: readonly RetentionRule[], db: TransactionClient): Promise<RetentionCount[]>;
  deleteBatch(
    rules: readonly RetentionRule[],
    limit: number,
    tx: TransactionClient,
  ): Promise<RetentionDeleted[]>;
}

/** Owning modules register their targets at startup, in both the API and the worker. */
@Injectable()
export class RetentionTargetRegistry {
  private readonly targets = new Map<RetentionCategory, RetentionTarget>();

  register(target: RetentionTarget): void {
    if (this.targets.has(target.category)) {
      throw new Error(`Duplicate retention target "${target.category}"`);
    }
    this.targets.set(target.category, target);
  }

  get(category: RetentionCategory): RetentionTarget {
    const target = this.targets.get(category);
    if (!target) throw new Error(`No retention target registered for "${category}"`);
    return target;
  }
}
