import { Inject, Injectable } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { ACCOUNT_NOTICE_EVENT } from './email.events.js';
import { maskEmail, maskPhone, normalizeEmail, normalizePhone } from '../domain/identifiers.js';
import { permissionsForSession, type Role } from '../domain/permissions.js';
import { PasswordAttempts } from './password-attempts.service.js';
import { PasswordRules } from './password-rules.service.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { isUniqueViolation } from './auth.service.js';
import type { Principal, RequestContext } from './principal.js';
import { SecondFactorPolicy } from './second-factor.js';
import { SecurityNotices } from './security-notices.js';
import { SessionService } from './session.service.js';
import { VerificationService } from './verification.service.js';

const identifierUnavailable = () =>
  new DomainError(
    'CONFLICT',
    'IDENTIFIER_UNAVAILABLE',
    'This phone number or email is already in use.',
  );

const identifierChanged = () =>
  new DomainError(
    'CONFLICT',
    'IDENTIFIER_CHANGED',
    'The phone number or email changed since the code was sent.',
  );

/** Self-service account security: password, verification, identifier changes, reset. */
@Injectable()
export class AccountService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly attempts: PasswordAttempts,
    private readonly passwords: PasswordRules,
    private readonly sessions: SessionService,
    private readonly verification: VerificationService,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
    private readonly notices: SecurityNotices,
    private readonly secondFactor: SecondFactorPolicy,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** The account as seen by one session: permissions are those of the session's application. */
  async getProfile(principal: Principal) {
    const { userId, clientType } = principal;
    const user = await this.prisma.user.findUniqueOrThrow({
      where: { id: userId },
      include: { roles: true },
    });
    return {
      id: user.id,
      displayName: user.displayName,
      phone: user.phone,
      phoneVerified: user.phoneVerifiedAt !== null,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      roles: user.roles.map((r) => r.role),
      permissions: [
        ...permissionsForSession(
          user.roles.map((r) => r.role as Role),
          clientType,
        ),
      ].sort(),
      mfaEnabled: user.mfaEnabledAt !== null,
      mfaState: principal.mfa,
      mfaRequired: await this.secondFactor.requiredFor(
        userId,
        user.roles.map((r) => r.role as Role),
        this.prisma,
      ),
    };
  }

  async updateDisplayName(principal: Principal, displayName: string) {
    await this.prisma.user.update({
      where: { id: principal.userId },
      data: { displayName: displayName.trim() },
    });
    return this.getProfile(principal);
  }

  /** Changes the password and signs out every other session. */
  async changePassword(
    principal: Principal,
    currentPassword: string,
    newPassword: string,
    context: RequestContext,
  ): Promise<void> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    await this.assertCurrentPassword(user, currentPassword, context);
    await this.passwords.assertAcceptable(
      newPassword,
      [user.phone ?? '', user.email ?? ''],
      user.displayName,
    );
    const passwordHash = await this.hasher.hash(newPassword);
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: user.id }, data: { passwordHash } });
      await this.notify(tx, user, 'PASSWORD_CHANGED');
      await this.sessions.revokeAllForUser(
        tx,
        user.id,
        'PASSWORD_CHANGED',
        { userId: user.id, context },
        principal.sessionId,
      );
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.password_changed',
          resourceType: 'user',
          resourceId: user.id,
          requestId: context.requestId ?? null,
        },
        tx,
      );
    });
  }

  /**
   * Starts a password reset. Always returns a request id, whether or not the account exists
   * (no enumeration); limits are applied silently for the same reason.
   */
  async requestPasswordReset(
    identifierInput: string,
    phoneCountry?: string,
  ): Promise<{ requestId: string }> {
    const isEmail = identifierInput.includes('@');
    let identifier: string;
    try {
      identifier = isEmail
        ? normalizeEmail(identifierInput)
        : normalizePhone(identifierInput, this.env.DEFAULT_PHONE_REGION, phoneCountry);
    } catch {
      return { requestId: randomUUID() };
    }
    const user = await this.prisma.user.findUnique({
      where: isEmail ? { email: identifier } : { phone: identifier },
    });
    if (!user || user.status !== 'ACTIVE') {
      return { requestId: randomUUID() };
    }
    try {
      const requestId = await this.prisma.$transaction((tx) =>
        this.verification.create(tx, {
          userId: user.id,
          purpose: 'PASSWORD_RESET',
          channel: isEmail ? 'EMAIL' : 'SMS',
          target: identifier,
        }),
      );
      return { requestId };
    } catch (error) {
      if (error instanceof DomainError && error.kind === 'RATE_LIMITED') {
        return { requestId: randomUUID() };
      }
      throw error;
    }
  }

  /** Completes a reset: new password, all sessions revoked, lockout cleared. */
  async confirmPasswordReset(
    input: { requestId: string; code: string; newPassword: string },
    context: RequestContext,
  ): Promise<void> {
    const challenge = await this.verification.check(input.requestId, input.code, {
      purposes: ['PASSWORD_RESET'],
    });
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: challenge.userId } });
    await this.passwords.assertAcceptable(
      input.newPassword,
      [user.phone ?? '', user.email ?? ''],
      user.displayName,
    );
    const passwordHash = await this.hasher.hash(input.newPassword);
    await this.prisma.$transaction(async (tx) => {
      await this.verification.markConsumed(tx, challenge.id);
      await tx.user.update({
        where: { id: user.id },
        data: {
          passwordHash,
          failedLoginCount: 0,
          lockedUntil: null,
          // A code delivered to the identifier proves control of it.
          ...(challenge.target === user.phone && !user.phoneVerifiedAt
            ? { phoneVerifiedAt: new Date() }
            : {}),
          ...(challenge.target === user.email && !user.emailVerifiedAt
            ? { emailVerifiedAt: new Date() }
            : {}),
        },
      });
      await this.notify(tx, user, 'PASSWORD_RESET');
      await this.sessions.revokeAllForUser(tx, user.id, 'PASSWORD_RESET', {
        userId: user.id,
        context,
      });
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.password_reset',
          resourceType: 'user',
          resourceId: user.id,
          requestId: context.requestId ?? null,
        },
        tx,
      );
    });
  }

  /** Sends a code to the account's current phone or email to prove ownership. */
  async requestVerification(
    principal: Principal,
    kind: 'phone' | 'email',
  ): Promise<{ challengeId: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    const target = kind === 'phone' ? user.phone : user.email;
    const verifiedAt = kind === 'phone' ? user.phoneVerifiedAt : user.emailVerifiedAt;
    if (!target) {
      throw new DomainError('RULE_VIOLATION', 'IDENTIFIER_MISSING', `The account has no ${kind}.`);
    }
    if (verifiedAt) {
      throw new DomainError('CONFLICT', 'ALREADY_VERIFIED', `The ${kind} is already verified.`);
    }
    const challengeId = await this.prisma.$transaction((tx) =>
      this.verification.create(tx, {
        userId: user.id,
        purpose: kind === 'phone' ? 'VERIFY_PHONE' : 'VERIFY_EMAIL',
        channel: kind === 'phone' ? 'SMS' : 'EMAIL',
        target,
      }),
    );
    return { challengeId };
  }

  /** Starts a phone/email change: re-authentication, then a code to the NEW identifier. */
  async requestIdentifierChange(
    principal: Principal,
    kind: 'phone' | 'email',
    newValue: string,
    currentPassword: string,
    context: RequestContext,
    phoneCountry?: string,
  ): Promise<{ challengeId: string }> {
    const user = await this.prisma.user.findUniqueOrThrow({ where: { id: principal.userId } });
    await this.assertCurrentPassword(user, currentPassword, context);
    const target =
      kind === 'phone'
        ? normalizePhone(newValue, this.env.DEFAULT_PHONE_REGION, phoneCountry)
        : normalizeEmail(newValue);
    const taken = await this.prisma.user.findFirst({
      where: kind === 'phone' ? { phone: target } : { email: target },
      select: { id: true },
    });
    if (taken) {
      throw identifierUnavailable();
    }
    const challengeId = await this.prisma.$transaction((tx) =>
      this.verification.create(tx, {
        userId: user.id,
        purpose: kind === 'phone' ? 'CHANGE_PHONE' : 'CHANGE_EMAIL',
        channel: kind === 'phone' ? 'SMS' : 'EMAIL',
        target,
      }),
    );
    return { challengeId };
  }

  /** Confirms a verification or identifier-change code for the signed-in user. */
  async confirmChallenge(
    principal: Principal,
    challengeId: string,
    code: string,
    context: RequestContext,
  ): Promise<void> {
    const challenge = await this.verification.check(challengeId, code, {
      userId: principal.userId,
      purposes: ['VERIFY_PHONE', 'VERIFY_EMAIL', 'CHANGE_PHONE', 'CHANGE_EMAIL'],
    });
    const now = new Date();
    try {
      await this.prisma.$transaction(async (tx) => {
        await this.verification.markConsumed(tx, challenge.id);
        const user = await tx.user.findUniqueOrThrow({ where: { id: principal.userId } });
        switch (challenge.purpose) {
          case 'VERIFY_PHONE':
            if (user.phone !== challenge.target) throw identifierChanged();
            await tx.user.update({ where: { id: user.id }, data: { phoneVerifiedAt: now } });
            break;
          case 'VERIFY_EMAIL':
            if (user.email !== challenge.target) throw identifierChanged();
            await tx.user.update({ where: { id: user.id }, data: { emailVerifiedAt: now } });
            break;
          case 'CHANGE_PHONE':
          case 'CHANGE_EMAIL': {
            const phone = challenge.purpose === 'CHANGE_PHONE';
            await tx.user.update({
              where: { id: user.id },
              data: phone
                ? { phone: challenge.target, phoneVerifiedAt: now }
                : { email: challenge.target, emailVerifiedAt: now },
            });
            // `user` still holds the old contacts, which is who is told (D-061b).
            await this.notices.contactChanged(tx, user, phone ? 'phone' : 'email');
            // Changing a login identifier signs out every other session.
            await this.sessions.revokeAllForUser(
              tx,
              user.id,
              phone ? 'PHONE_CHANGED' : 'EMAIL_CHANGED',
              { userId: user.id, context },
              principal.sessionId,
            );
            break;
          }
          default:
            throw new DomainError(
              'RULE_VIOLATION',
              'VERIFICATION_FAILED',
              'Unsupported challenge.',
            );
        }
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: user.id,
            action: `identity.${challenge.purpose.toLowerCase()}_confirmed`,
            resourceType: 'user',
            resourceId: user.id,
            requestId: context.requestId ?? null,
            metadata: {
              target: challenge.target.includes('@')
                ? maskEmail(challenge.target)
                : maskPhone(challenge.target),
            },
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error)) throw identifierUnavailable();
      throw error;
    }
  }

  async listSessions(principal: Principal) {
    const sessions = await this.prisma.userSession.findMany({
      where: { userId: principal.userId, revokedAt: null, absoluteExpiresAt: { gt: new Date() } },
      orderBy: { lastRefreshedAt: 'desc' },
      select: {
        id: true,
        clientType: true,
        createdAt: true,
        lastRefreshedAt: true,
        userAgent: true,
      },
    });
    return sessions.map((s) => ({ ...s, current: s.id === principal.sessionId }));
  }

  /** Revokes one of the caller's own sessions. Other users' sessions look like "not found". */
  async revokeOwnSession(
    principal: Principal,
    sessionId: string,
    context: RequestContext,
  ): Promise<void> {
    const owned = await this.prisma.userSession.findFirst({
      where: { id: sessionId, userId: principal.userId },
      select: { id: true },
    });
    if (!owned) {
      throw new DomainError('NOT_FOUND', 'SESSION_NOT_FOUND', 'The session was not found.');
    }
    await this.sessions.revoke(sessionId, 'REVOKED_BY_USER', { userId: principal.userId, context });
  }

  /** A wrong one counts toward the lockout; locked accounts get the same answer. */
  private async assertCurrentPassword(
    user: { id: string; passwordHash: string },
    password: string,
    context: RequestContext,
  ): Promise<void> {
    const outcome = await this.attempts.check(user, password, context, {
      via: 'current_password',
    });
    if (outcome !== 'OK') {
      throw new DomainError(
        'UNAUTHENTICATED',
        'INVALID_CREDENTIALS',
        'The current password is wrong.',
      );
    }
  }

  /** Queues an email about the account with the change itself; the worker sends it. */
  private async notify(
    tx: TransactionClient,
    user: { id: string; email: string | null },
    notice: 'PASSWORD_CHANGED' | 'PASSWORD_RESET',
  ): Promise<void> {
    if (!user.email) return;
    await this.outbox.append(tx, {
      eventType: ACCOUNT_NOTICE_EVENT,
      aggregateType: 'user',
      aggregateId: user.id,
      payload: { userId: user.id, notice },
    });
  }
}
