import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { NotificationApp, NotificationTypeValue } from '../domain/notification-policy.js';

export interface UnreadNotification {
  id: string;
  data: Record<string, unknown>;
  createdAt: Date;
}

/**
 * The unread records of one type that one account has in one application, newest first: for a
 * screen that shows them until they are dismissed (D-134). Dismissing is marking read.
 */
@Injectable()
export class UnreadNotifications {
  constructor(private readonly prisma: PrismaService) {}

  async of(
    userId: string,
    app: NotificationApp,
    type: NotificationTypeValue,
    limit: number,
  ): Promise<UnreadNotification[]> {
    const rows = await this.prisma.notification.findMany({
      where: { userId, app, type, readAt: null, erasedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: { id: true, data: true, createdAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      data: (r.data ?? {}) as Record<string, unknown>,
      createdAt: r.createdAt,
    }));
  }
}
