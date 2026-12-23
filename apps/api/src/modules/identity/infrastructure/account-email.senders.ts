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
  TransactionalSms,
} from '../../communications/communications.public.js';
import {
  ACCOUNT_NOTICE_EVENT,
  ACCOUNT_SMS_NOTICE_EVENT,
  STAFF_INVITED_EVENT,
} from '../application/email.events.js';
import { RecipientMarkets } from '../application/recipient-markets.js';

const NOTICES: readonly string[] = [
  'PASSWORD_CHANGED',
  'PASSWORD_RESET',
  'EMAIL_CHANGED',
  'PHONE_CHANGED',
  'MFA_RESET',
  'MFA_ENABLED',
  'MFA_DISABLED',
];

/** SMS notices, Arabic then English. They name no code, address or number. */
const SMS_NOTICES: Readonly<Record<string, string>> = {
  PHONE_CHANGED:
    'وصّل: تم تغيير رقم هاتف حسابك. إن لم تكن أنت فتواصل مع الدعم.\n' +
    'Wassel: your account phone number was changed. Not you? Contact support.',
  MFA_RESET:
    'وصّل: أزيلت خطوة التحقق الثانية من حسابك. إن لم تطلب ذلك فتواصل مع الدعم.\n' +
    'Wassel: your second sign-in step was removed. Not you? Contact support.',
  MFA_ENABLED:
    'وصّل: أضيفت خطوة تحقق ثانية إلى حسابك. إن لم تكن أنت فتواصل مع الدعم.\n' +
    'Wassel: a second sign-in step was added to your account. Not you? Contact support.',
  MFA_DISABLED:
    'وصّل: أوقفت خطوة التحقق الثانية في حسابك. إن لم تكن أنت فتواصل مع الدعم.\n' +
    'Wassel: the second sign-in step of your account was turned off. Not you? Contact support.',
};

/** Staff invitations and account notices (email and SMS): one handler per event type. */
@Injectable()
export class AccountEmailSenders implements OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly registry: EventHandlerRegistry,
    private readonly email: TransactionalEmail,
    private readonly sms: TransactionalSms,
    private readonly recipientMarkets: RecipientMarkets,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.register('identity.send-staff-invitation', STAFF_INVITED_EVENT, (e) => this.staff(e));
    this.register('identity.send-account-notice', ACCOUNT_NOTICE_EVENT, (e) => this.notice(e));
    this.register('identity.send-account-sms-notice', ACCOUNT_SMS_NOTICE_EVENT, (e) =>
      this.smsNotice(e),
    );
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

  /** Always to the sealed number: the one the account had when the change was made. */
  private async smsNotice(event: IntegrationEventJob): Promise<void> {
    const { notice, sealedTarget } = event.payload;
    const text = typeof notice === 'string' ? SMS_NOTICES[notice] : undefined;
    if (!text || typeof sealedTarget !== 'string') return;
    const to = openFromOutbox(
      this.env.OTP_HMAC_SECRET,
      sealedTarget,
      this.env.OUTBOX_SEAL_PREVIOUS_SECRETS,
    );
    if (!to) return;
    const userId = event.payload['userId'];
    await this.sms.deliver(
      event.messageId,
      to,
      notice as string,
      text,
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
