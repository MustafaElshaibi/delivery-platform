import { Inject, Injectable } from '@nestjs/common';
import { sealForOutbox } from '../../../common/security/outbox-seal.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { type ClientTypeValue, mayUseClient } from '../domain/client-policy.js';
import type { Role } from '../domain/permissions.js';
import {
  ACCOUNT_NOTICE_EVENT,
  ACCOUNT_SECURITY_EVENT,
  ACCOUNT_SMS_NOTICE_EVENT,
  type AccountSecurityType,
} from './email.events.js';

const APPS: readonly ClientTypeValue[] = [
  'CUSTOMER_APP',
  'COURIER_APP',
  'MERCHANT_WEB',
  'ADMIN_WEB',
];

export interface NoticeAccount {
  id: string;
  phone: string | null;
  email: string | null;
}

/**
 * Tells an account's holder about a change to how they sign in (D-061a to D-061c): an in-app
 * record in every application the account uses, and a message to the contact that was there
 * before. All through the outbox, inside the change's transaction; no message holds a code or
 * the new contact, and a channel that is not configured never stops the change.
 */
@Injectable()
export class SecurityNotices {
  constructor(
    private readonly outbox: OutboxWriter,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** `before` holds the contacts as they were. */
  async contactChanged(tx: TransactionClient, before: NoticeAccount, kind: 'phone' | 'email') {
    await this.inApp(tx, before.id, 'ACCOUNT_CONTACT_CHANGED');
    if (kind === 'email') {
      // The former address, which the account no longer holds.
      if (before.email) await this.email(tx, before.id, 'EMAIL_CHANGED', before.email);
      return;
    }
    if (before.phone) await this.sms(tx, before.id, 'PHONE_CHANGED', before.phone);
    if (before.email) await this.email(tx, before.id, 'PHONE_CHANGED');
  }

  async secondFactorReset(tx: TransactionClient, account: NoticeAccount) {
    await this.inApp(tx, account.id, 'ACCOUNT_MFA_RESET');
    await this.toContact(tx, account, 'MFA_RESET');
  }

  /** A first enrolment rests on the password alone, so the holder must be able to notice it. */
  async secondFactorAdded(tx: TransactionClient, account: NoticeAccount) {
    await this.inApp(tx, account.id, 'ACCOUNT_MFA_ENABLED');
    await this.toContact(tx, account, 'MFA_ENABLED');
  }

  /** Turned off by the holder's own session (a reset by support has its own notice). */
  async secondFactorTurnedOff(tx: TransactionClient, account: NoticeAccount) {
    await this.inApp(tx, account.id, 'ACCOUNT_MFA_DISABLED');
    await this.toContact(tx, account, 'MFA_DISABLED');
  }

  /** In-app only. */
  async recoveryCodesReplaced(tx: TransactionClient, userId: string) {
    await this.inApp(tx, userId, 'ACCOUNT_RECOVERY_CODES_REPLACED');
  }

  /** Email, or SMS for an account without one. */
  private async toContact(tx: TransactionClient, account: NoticeAccount, notice: string) {
    if (account.email) await this.email(tx, account.id, notice);
    else if (account.phone) await this.sms(tx, account.id, notice, account.phone);
  }

  private async inApp(tx: TransactionClient, userId: string, type: AccountSecurityType) {
    const roles = (await tx.userRoleGrant.findMany({ where: { userId } })).map(
      (g) => g.role as Role,
    );
    await this.append(tx, ACCOUNT_SECURITY_EVENT, userId, {
      userId,
      type,
      apps: APPS.filter((app) => mayUseClient(app, roles)),
    });
  }

  private email(tx: TransactionClient, userId: string, notice: string, former?: string) {
    return this.append(tx, ACCOUNT_NOTICE_EVENT, userId, {
      userId,
      notice,
      ...(former ? { sealedTarget: sealForOutbox(this.env.OTP_HMAC_SECRET, former) } : {}),
    });
  }

  private sms(tx: TransactionClient, userId: string, notice: string, phone: string) {
    return this.append(tx, ACCOUNT_SMS_NOTICE_EVENT, userId, {
      userId,
      notice,
      sealedTarget: sealForOutbox(this.env.OTP_HMAC_SECRET, phone),
    });
  }

  private async append(
    tx: TransactionClient,
    eventType: string,
    userId: string,
    payload: Record<string, unknown>,
  ) {
    await this.outbox.append(tx, {
      eventType,
      aggregateType: 'user',
      aggregateId: userId,
      payload,
    });
  }
}
