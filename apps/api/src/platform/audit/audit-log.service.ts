import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../database/prisma.service.js';

export interface AuditEntry {
  actorType: 'USER' | 'SYSTEM';
  actorId?: string | null;
  /** Dotted verb, e.g. `user.role_granted`, `order.status_overridden`. */
  action: string;
  resourceType: string;
  resourceId?: string | null;
  requestId?: string | null;
  /**
   * Minimal context needed for accountability (plan §20.5). Never store secrets, tokens,
   * full addresses or full order contents here.
   */
  metadata?: Record<string, unknown>;
}

/** Append-only audit trail. Rows cannot be updated or deleted (enforced by a DB trigger). */
@Injectable()
export class AuditLogService {
  constructor(private readonly prisma: PrismaService) {}

  /** Pass `tx` so the audit row commits atomically with the audited change. */
  async record(entry: AuditEntry, tx?: TransactionClient): Promise<void> {
    const client = tx ?? this.prisma;
    await client.auditLog.create({
      data: {
        actorType: entry.actorType,
        actorId: entry.actorId ?? null,
        action: entry.action,
        resourceType: entry.resourceType,
        resourceId: entry.resourceId ?? null,
        requestId: entry.requestId ?? null,
        metadata: (entry.metadata ?? {}) as object,
      },
    });
  }
}
