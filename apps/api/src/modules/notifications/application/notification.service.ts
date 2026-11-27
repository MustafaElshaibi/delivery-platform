import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { NotificationApp } from '../domain/notification-policy.js';

/** Who is asking: the account and the application its session belongs to (DC-002). */
export interface NotificationReader {
  userId: string;
  app: NotificationApp;
}

export interface NotificationView {
  id: string;
  type: string;
  data: Record<string, string>;
  createdAt: Date;
  readAt: Date | null;
}

export interface NotificationPage {
  items: NotificationView[];
  /** Pass as `before` for the next (older) page; null on the last page. */
  nextCursor: string | null;
  unreadCount: number;
}

export const DEFAULT_PAGE_SIZE = 20;
export const MAX_PAGE_SIZE = 50;

const notFound = () =>
  new DomainError('NOT_FOUND', 'NOTIFICATION_NOT_FOUND', 'The notification was not found.');

const select = { id: true, type: true, data: true, createdAt: true, readAt: true } as const;

const view = (row: {
  id: string;
  type: string;
  data: unknown;
  createdAt: Date;
  readAt: Date | null;
}): NotificationView => ({
  id: row.id,
  type: row.type,
  data:
    row.data && typeof row.data === 'object'
      ? Object.fromEntries(
          Object.entries(row.data as Record<string, unknown>).filter(
            (e): e is [string, string] => typeof e[1] === 'string',
          ),
        )
      : {},
  createdAt: row.createdAt,
  readAt: row.readAt,
});

/**
 * In-app notifications of the signed-in account, for the application of its session only: the
 * customer app never lists courier notifications of the same account, and the reverse. Another
 * account's (or application's) notification is 404.
 */
@Injectable()
export class NotificationService {
  constructor(private readonly prisma: PrismaService) {}

  /** Newest first, keyset-paginated on (created_at, id). */
  async list(
    reader: NotificationReader,
    options: { before?: string; limit?: number } = {},
  ): Promise<NotificationPage> {
    const limit = Math.min(Math.max(options.limit ?? DEFAULT_PAGE_SIZE, 1), MAX_PAGE_SIZE);
    const mine = { userId: reader.userId, app: reader.app };
    let older = {};
    if (options.before) {
      const cursor = await this.prisma.notification.findFirst({
        where: { id: options.before, ...mine },
        select: { id: true, createdAt: true },
      });
      if (!cursor) {
        throw new DomainError('INVALID_INPUT', 'INVALID_CURSOR', 'The page cursor is not valid.', [
          { field: 'before', issue: 'unknown' },
        ]);
      }
      older = {
        OR: [
          { createdAt: { lt: cursor.createdAt } },
          { createdAt: cursor.createdAt, id: { lt: cursor.id } },
        ],
      };
    }
    const [rows, unreadCount] = await Promise.all([
      this.prisma.notification.findMany({
        where: { ...mine, ...older },
        orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        take: limit + 1,
        select,
      }),
      this.unreadCount(reader),
    ]);
    const page = rows.slice(0, limit);
    return {
      items: page.map(view),
      nextCursor: rows.length > limit ? (page.at(-1)?.id ?? null) : null,
      unreadCount,
    };
  }

  unreadCount(reader: NotificationReader): Promise<number> {
    return this.prisma.notification.count({
      where: { userId: reader.userId, app: reader.app, readAt: null },
    });
  }

  /** Marks one notification read; marking it again keeps the first time. */
  async markRead(reader: NotificationReader, id: string): Promise<NotificationView> {
    const where = { id, userId: reader.userId, app: reader.app };
    await this.prisma.notification.updateMany({
      where: { ...where, readAt: null },
      data: { readAt: new Date() },
    });
    const row = await this.prisma.notification.findFirst({ where, select });
    if (!row) throw notFound();
    return view(row);
  }

  /** Marks every unread notification of this account and application read. */
  async markAllRead(reader: NotificationReader): Promise<{ updated: number }> {
    const { count } = await this.prisma.notification.updateMany({
      where: { userId: reader.userId, app: reader.app, readAt: null },
      data: { readAt: new Date() },
    });
    return { updated: count };
  }
}
