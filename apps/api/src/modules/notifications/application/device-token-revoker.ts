import { Injectable, type OnModuleInit } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../../platform/messaging/event-handler.registry.js';

/**
 * Worker side of "sign out revokes push" (T-NOTIFY-003): every way a session ends (logout,
 * password reset, an administrator, refresh-token reuse) appends `identity.sessions_revoked`;
 * the tokens registered by those sessions are revoked in the handler's own transaction.
 * Until the worker processes the event (seconds) a token can still receive a push.
 */
@Injectable()
export class DeviceTokenRevoker implements OnModuleInit {
  constructor(private readonly registry: EventHandlerRegistry) {}

  onModuleInit(): void {
    this.registry.register({
      kind: 'transactional',
      consumer: 'notifications.revoke-device-tokens',
      eventType: 'identity.sessions_revoked',
      handle: async (event, tx) => {
        const ids = event.payload['sessionIds'];
        await this.revokeForSessions(
          Array.isArray(ids) ? ids.filter((i): i is string => typeof i === 'string') : [],
          tx,
        );
      },
    });
  }

  async revokeForSessions(sessionIds: string[], tx: TransactionClient): Promise<number> {
    if (sessionIds.length === 0) return 0;
    const { count } = await tx.deviceToken.updateMany({
      where: { sessionId: { in: sessionIds }, revokedAt: null },
      data: { revokedAt: new Date(), revokedReason: 'SESSION_ENDED' },
    });
    return count;
  }
}
