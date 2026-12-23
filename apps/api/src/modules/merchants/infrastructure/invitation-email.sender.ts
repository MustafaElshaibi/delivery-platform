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
import { TransactionalEmail } from '../../communications/communications.public.js';
import { MERCHANT_INVITATION_CREATED_EVENT } from '../application/email.events.js';

/** Emails a merchant invitation, unless it was accepted, replaced or has expired meanwhile. */
@Injectable()
export class MerchantInvitationEmailSender implements ExternalEventHandler, OnModuleInit {
  readonly kind = 'external';
  readonly consumer = 'merchants.send-invitation-email';
  readonly eventType = MERCHANT_INVITATION_CREATED_EVENT;

  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: EventHandlerRegistry,
    private readonly email: TransactionalEmail,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.registry.register(this);
  }

  async handle(event: IntegrationEventJob): Promise<void> {
    const { invitationId, sealedToken } = event.payload;
    if (typeof invitationId !== 'string' || typeof sealedToken !== 'string') return;
    const invitation = await this.prisma.merchantInvitation.findUnique({
      where: { id: invitationId },
      include: { merchant: { select: { name: true, nameAr: true, marketId: true } } },
    });
    if (
      !invitation ||
      invitation.acceptedAt ||
      invitation.revokedAt ||
      invitation.expiresAt.getTime() <= Date.now()
    ) {
      return;
    }
    const token = openFromOutbox(
      this.env.OTP_HMAC_SECRET,
      sealedToken,
      this.env.OUTBOX_SEAL_PREVIOUS_SECRETS,
    );
    const base = this.env.MERCHANT_WEB_URL?.replace(/\/+$/, '');
    await this.email.deliver(
      event.messageId,
      invitation.email,
      {
        kind: 'merchant_invitation',
        merchantNameAr: invitation.merchant.nameAr ?? invitation.merchant.name,
        merchantNameEn: invitation.merchant.name,
        token,
        expiresAt: invitation.expiresAt,
        // In the fragment, which browsers do not send to the server.
        link: base ? `${base}/accept-invitation#code=${token}` : null,
      },
      invitation.merchant.marketId,
    );
  }
}
