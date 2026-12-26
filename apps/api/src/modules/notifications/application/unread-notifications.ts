import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import type { NotificationApp, NotificationTypeValue } from '../domain/notification-policy.js';

export interface UnreadNotification {
  id: string;
  type: string;
  data: Record<string, unknown>;
  createdAt: Date;
}

/**
 * The unread records of these types that one account has in one application, newest first: for a
 * screen that shows them until they are dismissed (D-134). Dismissing is marking read.
 */
@Injectable()
export class UnreadNotifications {
  constructor(private readonly prisma: PrismaService) {}

  async of(
    userId: string,
    app: NotificationApp,
    types: readonly NotificationTypeValue[],
    limit: number,
  ): Promise<UnreadNotification[]> {
    const rows = await this.prisma.notification.findMany({
      where: { userId, app, type: { in: [...types] }, readAt: null, erasedAt: null },
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: limit,
      select: { id: true, type: true, data: true, createdAt: true },
    });
    return rows.map((r) => ({
      id: r.id,
      type: r.type,
      data: (r.data ?? {}) as Record<string, unknown>,
      createdAt: r.createdAt,
    }));
  }
}
