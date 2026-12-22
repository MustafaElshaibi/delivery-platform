import { Injectable } from '@nestjs/common';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { RequestContext } from './principal.js';
import { SessionService } from './session.service.js';

/**
 * The COURIER role follows the courier profile (D-022): granted when Operations approves an
 * application, revoked on suspension or rejection, together with the courier-app sessions. The
 * delivery module calls this inside its own transaction; it never writes identity tables itself.
 */
@Injectable()
export class CourierAccountCommands {
  constructor(private readonly sessions: SessionService) {}

  async grantCourierRole(tx: TransactionClient, userId: string, grantedBy: string): Promise<void> {
    await tx.userRoleGrant.createMany({
      data: [{ userId, role: 'COURIER', grantedBy }],
      skipDuplicates: true,
    });
  }

  async revokeCourierRole(
    tx: TransactionClient,
    userId: string,
    actor: { userId: string | null; context: RequestContext },
  ): Promise<void> {
    await this.sessions.lockAccount(tx, userId);
    await tx.userRoleGrant.deleteMany({ where: { userId, role: 'COURIER' } });
    const live = await tx.userSession.findMany({
      where: { userId, clientType: 'COURIER_APP', revokedAt: null },
      select: { id: true },
    });
    for (const s of live) {
      await this.sessions.revoke(s.id, 'COURIER_STATUS_CHANGED', actor, tx);
    }
  }
}
