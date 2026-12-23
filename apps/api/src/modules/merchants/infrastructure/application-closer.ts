import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { EventHandlerRegistry } from '../../../platform/messaging/event-handler.registry.js';
import { ACCOUNT_SUSPENDED_REASON } from '../domain/merchant-application.js';

/**
 * A suspended account's undecided store application is closed and its pending merchant rejected,
 * so nothing is left to approve (T-MERCHANT-009). Safe to run again.
 */
@Injectable()
export class MerchantApplicationCloser implements OnModuleInit {
  constructor(
    private readonly registry: EventHandlerRegistry,
    private readonly audit: AuditLogService,
  ) {}

  onModuleInit(): void {
    this.registry.register({
      kind: 'transactional',
      consumer: 'merchants.close-application-of-suspended-account',
      eventType: 'identity.user_suspended',
      handle: async (event, tx) => {
        const userId = event.payload['userId'];
        if (typeof userId === 'string') await this.close(userId, tx);
      },
    });
  }

  async close(userId: string, tx: TransactionClient): Promise<void> {
    const row = await tx.merchantApplication.findFirst({
      where: { applicantId: userId, decidedAt: null },
    });
    if (!row) return;
    // The merchant first, then the application: the order of the staff decision.
    const { count } = await tx.merchant.updateMany({
      where: { id: row.merchantId, status: 'PENDING_REVIEW' },
      data: { status: 'REJECTED', statusReason: ACCOUNT_SUSPENDED_REASON },
    });
    if (count === 0) return;
    await tx.merchantApplication.update({
      where: { id: row.id },
      data: { outcome: 'CLOSED', decisionReason: ACCOUNT_SUSPENDED_REASON, decidedAt: new Date() },
    });
    await this.audit.record(
      {
        actorType: 'SYSTEM',
        actorId: null,
        action: 'merchant.application_closed',
        resourceType: 'merchant',
        resourceId: row.merchantId,
        requestId: null,
        metadata: { applicationId: row.id, cause: 'account_suspended' },
      },
      tx,
    );
  }
}
