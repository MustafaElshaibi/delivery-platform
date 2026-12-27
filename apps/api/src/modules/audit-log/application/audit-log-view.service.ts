import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogReader } from '../../../platform/audit/audit-log.reader.js';
import { redactMetadata } from '../../../platform/audit/redact-metadata.js';
import { AccountDirectory } from '../../identity/identity.public.js';

/** The window applied when the caller names no start and no single resource or request. */
export const DEFAULT_RANGE_DAYS = 7;
/** How far back the terms to choose from are looked for. */
const TERMS_FROM_LATEST = 20_000;

export interface AuditLogQuery {
  actorId?: string | undefined;
  action?: string | undefined;
  resourceType?: string | undefined;
  resourceId?: string | undefined;
  requestId?: string | undefined;
  from?: string | undefined;
  to?: string | undefined;
  cursor?: string | undefined;
  limit?: number | undefined;
}

export interface AuditLogEntryView {
  id: string;
  occurredAt: string;
  actorType: 'USER' | 'SYSTEM';
  actorId: string | null;
  actorName: string | null;
  action: string;
  resourceType: string;
  resourceId: string | null;
  requestId: string | null;
  metadata: Record<string, unknown>;
}

const invalid = (field: string, issue: string) =>
  new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Request validation failed.', [
    { field, issue },
  ]);

const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i;

/**
 * The cursor carries the window of the first page: a default "last 7 days" must not move while
 * the reader pages through it.
 */
function encodeCursor(row: { occurredAt: Date; id: string }, from: Date | undefined): string {
  return Buffer.from(
    `${row.occurredAt.toISOString()}|${row.id}|${from?.toISOString() ?? ''}`,
  ).toString('base64url');
}

function decodeCursor(cursor: string) {
  const [at, id, from] = Buffer.from(cursor, 'base64url').toString('utf8').split('|');
  const occurredAt = new Date(at ?? '');
  const start = from ? new Date(from) : undefined;
  if (
    Number.isNaN(occurredAt.getTime()) ||
    !UUID.test(id ?? '') ||
    (start && Number.isNaN(start.getTime()))
  ) {
    throw new DomainError('INVALID_INPUT', 'INVALID_CURSOR', 'The page cursor is not valid.', [
      { field: 'cursor', issue: 'unknown' },
    ]);
  }
  return { before: { occurredAt, id: id as string }, from: start };
}

function date(value: string | undefined, field: string): Date | undefined {
  if (value === undefined) return undefined;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw invalid(field, 'not a date');
  return parsed;
}

/** `GET /admin/audit-logs`: the trail with actor names and redacted metadata. Read-only. */
@Injectable()
export class AuditLogView {
  constructor(
    private readonly reader: AuditLogReader,
    private readonly directory: AccountDirectory,
  ) {}

  terms() {
    return this.reader.recentTerms(TERMS_FROM_LATEST);
  }

  async list(query: AuditLogQuery) {
    const limit = query.limit ?? 50;
    const cursor = query.cursor ? decodeCursor(query.cursor) : undefined;
    const to = date(query.to, 'to');
    let from = date(query.from, 'from') ?? cursor?.from;
    if (!from && !query.resourceId && !query.requestId) {
      from = new Date((to ?? new Date()).getTime() - DEFAULT_RANGE_DAYS * 86_400_000);
    }
    if (from && to && from > to) throw invalid('from', 'must not be after `to`');

    const rows = await this.reader.list({
      actorId: query.actorId,
      action: query.action,
      resourceType: query.resourceType,
      resourceId: query.resourceId,
      requestId: query.requestId,
      from,
      to,
      before: cursor?.before,
      limit: limit + 1,
    });
    const page = rows.slice(0, limit);
    const last = rows.length > limit ? page.at(-1) : undefined;
    const names = await this.directory.displayNames([
      ...new Set(page.flatMap((r) => (r.actorType === 'USER' && r.actorId ? [r.actorId] : []))),
    ]);
    return {
      items: page.map((r): AuditLogEntryView => ({
        id: r.id,
        occurredAt: r.occurredAt.toISOString(),
        actorType: r.actorType,
        actorId: r.actorId,
        actorName: r.actorId ? (names.get(r.actorId) ?? null) : null,
        action: r.action,
        resourceType: r.resourceType,
        resourceId: r.resourceId,
        requestId: r.requestId,
        metadata: redactMetadata(r.metadata ?? {}) as Record<string, unknown>,
      })),
      nextCursor: last ? encodeCursor(last, from) : null,
      from: from?.toISOString() ?? null,
    };
  }
}
