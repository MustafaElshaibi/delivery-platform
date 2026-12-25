import { Injectable } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';

/** Accounts per transaction, so a large platform is not locked for long. */
const BATCH_USERS = 200;

/**
 * Ends every session of every account (ASVS 7.4.5), for an incident such as a leaked signing key
 * or database copy. Run by the operator on the server (`sessions:revoke-all`), not offered in the
 * console: it signs out staff, merchants, couriers and customers at once. A sign-in made while it
 * runs keeps its new session. Running it again is harmless.
 */
@Injectable()
export class AllSessionsRevocation {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
  ) {}

  async run(reason: string): Promise<{ accounts: number; sessions: number }> {
    // Only what was open when the command started.
    const startedAt = new Date();
    const open = { revokedAt: null, createdAt: { lte: startedAt } };
    let accounts = 0;
    let sessions = 0;
    for (;;) {
      const users = await this.prisma.userSession.findMany({
        where: open,
        distinct: ['userId'],
        select: { userId: true },
        take: BATCH_USERS,
      });
      if (users.length === 0) break;
      sessions += await this.prisma.$transaction(async (tx) => {
        const ended = await tx.userSession.updateManyAndReturn({
          where: { ...open, userId: { in: users.map((u) => u.userId) } },
          data: { revokedAt: new Date(), revokedReason: 'ALL_SESSIONS_REVOKED' },
          select: { id: true, userId: true },
        });
        const byUser = new Map<string, string[]>();
        for (const { id, userId } of ended) {
          byUser.set(userId, [...(byUser.get(userId) ?? []), id]);
        }
        for (const [userId, sessionIds] of byUser) {
          // Disconnects the live sockets at once (realtime).
          await this.outbox.append(tx, {
            eventType: 'identity.sessions_revoked',
            aggregateType: 'user',
            aggregateId: userId,
            payload: { userId, sessionIds },
          });
        }
        return ended.length;
      });
      accounts += users.length;
    }
    await this.audit.record({
      actorType: 'SYSTEM',
      action: 'auth.all_sessions_revoked',
      resourceType: 'user_session',
      resourceId: null,
      metadata: { reason, accounts, sessions },
    });
    return { accounts, sessions };
  }
}
