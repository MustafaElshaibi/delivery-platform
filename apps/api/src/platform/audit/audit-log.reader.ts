import { Injectable } from '@nestjs/common';
import { Prisma } from '../../generated/prisma/client.js';
import { PrismaService } from '../database/prisma.service.js';

export interface AuditLogFilter {
  actorId?: string | undefined;
  /** An exact action, or a prefix ending in `.`. */
  action?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  requestId?: string | undefined;
  from?: Date | undefined;
  to?: Date | undefined;
  /** Keyset position: only rows older than this one. */
  before?: { occurredAt: Date; id: string } | undefined;
  limit: number;
}

export interface AuditLogRow {
  id: string;
  occurredAt: Date;
  actorType: 'USER' | 'SYSTEM';
  actorId: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  metadata: unknown;
}

const likeLiteral = (value: string) => value.replace(/[\\%_]/g, '\\$&');

/** Read side of the audit trail (the table is append-only; there is no write here). */
@Injectable()
export class AuditLogReader {
  constructor(private readonly prisma: PrismaService) {}

  /** The kinds of action and record among the latest `rows` entries, for a filter to choose from. */
  async recentTerms(rows: number): Promise<{ actions: string[]; resourceTypes: string[] }> {
    const found = await this.prisma.$queryRaw<{ action: string; resourceType: string }[]>`
      SELECT DISTINCT action, resource_type AS "resourceType"
        FROM (SELECT action, resource_type FROM audit_logs
               ORDER BY occurred_at DESC LIMIT ${rows}) AS latest`;
    const sorted = (values: string[]) => [...new Set(values)].sort();
    return {
      actions: sorted(found.map((r) => r.action)),
      resourceTypes: sorted(found.map((r) => r.resourceType)),
    };
  }

  /** Newest first on (occurred_at, id). */
  list(filter: AuditLogFilter): Promise<AuditLogRow[]> {
    const where: Prisma.Sql[] = [Prisma.sql`true`];
    if (filter.actorId) where.push(Prisma.sql`actor_id = ${filter.actorId}::uuid`);
    if (filter.action) {
      where.push(
        filter.action.endsWith('.')
          ? Prisma.sql`action LIKE ${`${likeLiteral(filter.action)}%`}`
          : Prisma.sql`action = ${filter.action}`,
      );
    }
    if (filter.resourceType) where.push(Prisma.sql`resource_type = ${filter.resourceType}`);
    if (filter.resourceId) where.push(Prisma.sql`resource_id = ${filter.resourceId}`);
    if (filter.requestId) where.push(Prisma.sql`request_id = ${filter.requestId}`);
    // Instants go as ISO text with their offset, so the session time zone cannot shift them.
    const at = (value: Date) => Prisma.sql`${value.toISOString()}::timestamptz`;
    if (filter.from) where.push(Prisma.sql`occurred_at >= ${at(filter.from)}`);
    if (filter.to) where.push(Prisma.sql`occurred_at <= ${at(filter.to)}`);
    if (filter.before) {
      where.push(
        Prisma.sql`(occurred_at, id) < (${at(filter.before.occurredAt)}, ${filter.before.id}::uuid)`,
      );
    }
    return this.prisma.$queryRaw<AuditLogRow[]>`
      SELECT id::text AS id, occurred_at AS "occurredAt", actor_type::text AS "actorType",
             actor_id::text AS "actorId", action, resource_type AS "resourceType",
             resource_id AS "resourceId", request_id AS "requestId", metadata
        FROM audit_logs
       WHERE ${Prisma.join(where, ' AND ')}
       ORDER BY occurred_at DESC, id DESC
       LIMIT ${filter.limit}`;
  }
}
