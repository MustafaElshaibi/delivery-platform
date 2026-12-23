import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { openFromOutbox } from '../../../common/security/outbox-seal.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  EventHandlerRegistry,
  type ExternalEventHandler,
} from '../../../platform/messaging/event-handler.registry.js';
import type { IntegrationEventJob } from '../../../platform/messaging/outbox.types.js';
import {
  type AccountNotice,
  TransactionalEmail,
} from '../../communications/communications.public.js';
import { ACCOUNT_NOTICE_EVENT, STAFF_INVITED_EVENT } from '../application/email.events.js';
import { RecipientMarkets } from '../application/recipient-markets.js';

const NOTICES: readonly string[] = ['PASSWORD_CHANGED', 'PASSWORD_RESET', 'EMAIL_CHANGED'];

/** Staff invitations and account notices: one handler per event type. */
@Injectable()
export class AccountEmailSenders implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: EventHandlerRegistry,
    private readonly email: TransactionalEmail,
    private readonly recipientMarkets: RecipientMarkets,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.register('identity.send-staff-invitation', STAFF_INVITED_EVENT, (e) => this.staff(e));
    this.register('identity.send-account-notice', ACCOUNT_NOTICE_EVENT, (e) => this.notice(e));
  }

  private register(consumer: string, eventType: string, handle: ExternalEventHandler['handle']) {
    this.registry.register({ kind: 'external', consumer, eventType, handle });
  }

  private async staff(event: IntegrationEventJob): Promise<void> {
    const user = await this.user(event);
    if (!user?.email || user.status !== 'ACTIVE') return;
    const base = this.env.ADMIN_WEB_URL?.replace(/\/+$/, '');
    await this.email.deliver(event.messageId, user.email, {
      kind: 'staff_invitation',
      link: base ? `${base}/reset-password` : null,
    });
  }

  private async notice(event: IntegrationEventJob): Promise<void> {
    const { notice, sealedTarget } = event.payload;
    if (typeof notice !== 'string' || !NOTICES.includes(notice)) return;
    // A changed email is announced to the former address, which the account no longer holds.
    const to =
      typeof sealedTarget === 'string'
        ? openFromOutbox(
            this.env.OTP_HMAC_SECRET,
            sealedTarget,
            this.env.OUTBOX_SEAL_PREVIOUS_SECRETS,
          )
        : (await this.user(event))?.email;
    if (!to) return;
    const userId = event.payload['userId'];
    await this.email.deliver(
      event.messageId,
      to,
      { kind: 'account_notice', notice: notice as AccountNotice },
      typeof userId === 'string' ? await this.recipientMarkets.of(userId) : undefined,
    );
  }

  private user(event: IntegrationEventJob) {
    const userId = event.payload['userId'];
    if (typeof userId !== 'string') return Promise.resolve(null);
    return this.prisma.user.findUnique({
      where: { id: userId },
      select: { email: true, status: true },
    });
  }
}
