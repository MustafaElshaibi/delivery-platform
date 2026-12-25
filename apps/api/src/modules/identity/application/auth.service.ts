import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type ClientTypeValue,
  loginIdentifierKind,
  mayUseClient,
} from '../domain/client-policy.js';
import { maskPhone, normalizeEmail, normalizePhone } from '../domain/identifiers.js';
import type { Role } from '../domain/permissions.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { PasswordAttempts } from './password-attempts.service.js';
import { PasswordRules } from './password-rules.service.js';
import type { RequestContext } from './principal.js';
import { type IssuedTokens, SessionService } from './session.service.js';
import { VerificationService } from './verification.service.js';

export const invalidCredentials = () =>
  new DomainError('UNAUTHENTICATED', 'INVALID_CREDENTIALS', 'The credentials are not valid.');

export function isUniqueViolation(error: unknown): boolean {
  return (error as { code?: string } | null)?.code === 'P2002';
}

@Injectable()
export class AuthService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly verification: VerificationService,
    private readonly audit: AuditLogService,
    private readonly passwords: PasswordRules,
    private readonly attempts: PasswordAttempts,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  /** Customer self-registration (phone + password). The phone starts unverified. */
  async registerCustomer(
    input: { phone: string; phoneCountry?: string; password: string; displayName: string },
    context: RequestContext,
  ): Promise<IssuedTokens & { userId: string; phoneVerificationId: string }> {
    const phone = normalizePhone(input.phone, this.env.DEFAULT_PHONE_REGION, input.phoneCountry);
    await this.passwords.assertAcceptable(input.password, [phone], input.displayName);
    const passwordHash = await this.hasher.hash(input.password);
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            phone,
            passwordHash,
            displayName: input.displayName.trim(),
            roles: { create: [{ role: 'CUSTOMER' }] },
          },
          select: { id: true },
        });
        const phoneVerificationId = await this.verification.create(tx, {
          userId: user.id,
          purpose: 'VERIFY_PHONE',
          channel: 'SMS',
          target: phone,
        });
        await this.audit.record(
          {
            actorType: 'USER',
            actorId: user.id,
            action: 'user.registered',
            resourceType: 'user',
            resourceId: user.id,
            requestId: context.requestId ?? null,
            metadata: { role: 'CUSTOMER', phone: maskPhone(phone) },
          },
          tx,
        );
        const tokens = await this.sessions.issue(tx, user.id, 'CUSTOMER_APP', 'SATISFIED', context);
        return { ...tokens, userId: user.id, phoneVerificationId };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainError(
          'CONFLICT',
          'IDENTIFIER_UNAVAILABLE',
          'An account with this phone number already exists.',
        );
      }
      throw error;
    }
  }

  /**
   * Login. Phone for customer/courier apps, email for merchant/admin web (D-002).
   * Generic INVALID_CREDENTIALS for unknown identifier, wrong password and locked accounts, with
   * equalized timing. Lockout is progressive and stored in PostgreSQL.
   */
  async login(
    input: {
      identifier: string;
      phoneCountry?: string;
      password: string;
      clientType: ClientTypeValue;
      presentRefreshToken?: string;
    },
    context: RequestContext,
  ): Promise<IssuedTokens> {
    let identifier: string;
    const kind = loginIdentifierKind(input.clientType);
    try {
      identifier =
        kind === 'phone'
          ? normalizePhone(input.identifier, this.env.DEFAULT_PHONE_REGION, input.phoneCountry)
          : normalizeEmail(input.identifier);
    } catch {
      await this.hasher.verifyAgainstDummy(input.password);
      throw invalidCredentials();
    }

    const user = await this.checkPassword(
      kind === 'phone' ? { phone: identifier } : { email: identifier },
      input.password,
      context,
    );
    const assertMayUse = (roles: Role[]) => {
      if (mayUseClient(input.clientType, roles)) return;
      throw new DomainError(
        'FORBIDDEN',
        'CLIENT_NOT_ALLOWED',
        'This account cannot sign in to this application.',
      );
    };
    assertMayUse(user.roles.map((r) => r.role as Role));

    const rehash = this.hasher.needsRehash(user.passwordHash)
      ? await this.hasher.hash(input.password)
      : undefined;
    return this.prisma.$transaction(async (tx) => {
      const mfa = await this.sessions.mfaState(
        { userId: user.id, clientType: input.clientType, mfaVerifiedAt: null, user },
        tx,
      );
      // The failure counter is only cleared once the login is COMPLETE. With MFA pending it
      // stays, so MFA failures accumulate across sessions (cleared by MfaService on success).
      const complete = mfa !== 'PENDING_VERIFICATION';
      // Again under the account's lock: a role may have been taken away since the read above.
      await this.sessions.lockAccount(tx, user.id);
      assertMayUse(await this.sessions.heldRoles(tx, user.id));
      await tx.user.update({
        where: { id: user.id },
        data: {
          ...(complete ? { failedLoginCount: 0, lockedUntil: null } : {}),
          ...(rehash ? { passwordHash: rehash } : {}),
        },
      });
      if (input.presentRefreshToken) {
        await this.sessions.revokeReplaced(
          tx,
          input.presentRefreshToken,
          user.id,
          input.clientType,
          context,
        );
      }
      const tokens = await this.sessions.issue(tx, user.id, input.clientType, mfa, context);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: user.id,
          action: 'auth.login_succeeded',
          resourceType: 'user_session',
          resourceId: tokens.sessionId,
          requestId: context.requestId ?? null,
          metadata: { clientType: input.clientType, factor: 'password', mfa },
        },
        tx,
      );
      return tokens;
    });
  }

  /**
   * The password check shared by login and invitation acceptance (T-AUTH-019): generic
   * INVALID_CREDENTIALS for an unknown account, a locked account and a wrong password, with
   * equalised timing; a wrong password counts toward the same progressive lockout; a suspended
   * account is refused once the password is right. The attempt is counted before the password
   * is verified (PasswordAttempts). It never clears the failure counter: only a completed login
   * does.
   */
  async checkPassword(
    where: { phone: string } | { email: string },
    password: string,
    context: RequestContext,
  ) {
    const user = await this.prisma.user.findUnique({ where, include: { roles: true } });
    if (!user) {
      await this.hasher.verifyAgainstDummy(password);
      throw invalidCredentials();
    }
    // A locked account gets the same answer, after a dummy verification.
    if ((await this.attempts.check(user, password, context)) !== 'OK') {
      throw invalidCredentials();
    }
    if (user.status !== 'ACTIVE') {
      throw new DomainError('FORBIDDEN', 'ACCOUNT_SUSPENDED', 'This account is suspended.');
    }
    return user;
  }

  async logout(userId: string, sessionId: string, context: RequestContext): Promise<void> {
    await this.sessions.revoke(sessionId, 'LOGOUT', { userId, context });
  }
}
