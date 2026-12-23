import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { normalizeEmail } from '../domain/identifiers.js';
import { type PermissionValue, permissionsFor, type Role } from '../domain/permissions.js';
import { PasswordRules } from './password-rules.service.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { AuthService } from './auth.service.js';
import type { RequestContext } from './principal.js';
import { SessionService } from './session.service.js';
import { VerificationService } from './verification.service.js';

const proofFailed = () =>
  new DomainError(
    'RULE_VIOLATION',
    'VERIFICATION_FAILED',
    'The verification code is invalid or has expired.',
  );

/**
 * Commands the merchants module runs inside ITS OWN transaction (AGENTS §2: no access to identity
 * tables from outside). The MERCHANT role is derived from active memberships (ADR-0011): it is
 * granted and revoked only here, never through the admin role endpoints, and it grants no data
 * permissions — it only lets the account open a MERCHANT_WEB session.
 */
@Injectable()
export class MerchantAccountCommands {
  constructor(
    private readonly prisma: PrismaService,
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
    private readonly auth: AuthService,
    private readonly verification: VerificationService,
    private readonly passwords: PasswordRules,
  ) {}

  /** Hash outside the transaction (argon2 is deliberately slow). */
  async preparePassword(email: string, password: string, displayName: string): Promise<string> {
    await this.passwords.assertAcceptable(password, [normalizeEmail(email)], displayName);
    return this.hasher.hash(password);
  }

  /**
   * Creates an email/password account for an invitee. The email is NOT marked verified: the
   * invitation link was handed to the inviter, so accepting it proves nothing about the mailbox
   * (D-002b principles applied to email).
   */
  async createInvitedAccount(
    tx: TransactionClient,
    input: { email: string; passwordHash: string; displayName: string },
  ): Promise<string> {
    const email = normalizeEmail(input.email);
    const existing = await tx.user.findUnique({ where: { email }, select: { id: true } });
    if (existing) {
      throw new DomainError(
        'CONFLICT',
        'INVITATION_REQUIRES_SIGN_IN',
        'An account with this email already exists. Accept with that account instead.',
      );
    }
    const user = await tx.user.create({
      data: { email, passwordHash: input.passwordHash, displayName: input.displayName.trim() },
      select: { id: true },
    });
    return user.id;
  }

  /** Display name and email for member lists (no other identity data leaves the module). */
  async profiles(
    tx: TransactionClient,
    userIds: string[],
  ): Promise<Map<string, { displayName: string; email: string | null }>> {
    const rows = await tx.user.findMany({
      where: { id: { in: userIds } },
      select: { id: true, displayName: true, email: true },
    });
    return new Map(rows.map((r) => [r.id, { displayName: r.displayName, email: r.email }]));
  }

  /** The account's email and whether its ownership was proven (D-022: acceptance needs it). */
  async emailOf(
    tx: TransactionClient,
    userId: string,
  ): Promise<{ email: string; verified: boolean } | null> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { email: true, emailVerifiedAt: true },
    });
    return user?.email ? { email: user.email, verified: user.emailVerifiedAt !== null } : null;
  }

  /**
   * Existing-account invitation acceptance, step 1 (T-AUTH-019): the password of the account
   * that holds the invited email (same lockout, timing and generic error as login), then a
   * single-purpose code to that mailbox. No session is issued.
   */
  async startInvitationProof(
    invitedEmail: string,
    password: string,
    context: RequestContext,
    marketId?: string,
  ): Promise<{ challengeId: string }> {
    const email = normalizeEmail(invitedEmail);
    const user = await this.auth.checkPassword({ email }, password, context);
    const challengeId = await this.prisma.$transaction((tx) =>
      this.verification.create(tx, {
        userId: user.id,
        purpose: 'ACCEPT_INVITATION',
        channel: 'EMAIL',
        target: email,
        marketId,
      }),
    );
    return { challengeId };
  }

  /**
   * Step 2, outside the acceptance transaction: checks the code (each try is counted and
   * committed). The challenge must be an ACCEPT_INVITATION code sent to the invited email for
   * the account that holds it.
   */
  async checkInvitationProof(
    challengeId: string,
    code: string,
    invitedEmail: string,
  ): Promise<{ userId: string }> {
    const email = normalizeEmail(invitedEmail);
    const user = await this.prisma.user.findUnique({ where: { email }, select: { id: true } });
    if (!user) throw proofFailed();
    const proof = await this.verification.check(challengeId, code, {
      purposes: ['ACCEPT_INVITATION'],
      userId: user.id,
    });
    if (proof.target !== email) throw proofFailed();
    return { userId: user.id };
  }

  /**
   * Inside the acceptance transaction: consumes the code (exactly once) and records the
   * mailbox as verified, because the code proved it.
   */
  async consumeInvitationProof(
    tx: TransactionClient,
    challengeId: string,
    userId: string,
  ): Promise<void> {
    await this.verification.markConsumed(tx, challengeId);
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { status: true },
    });
    if (user.status !== 'ACTIVE') {
      throw new DomainError('FORBIDDEN', 'ACCOUNT_SUSPENDED', 'This account is suspended.');
    }
    await tx.user.updateMany({
      where: { id: userId, emailVerifiedAt: null },
      data: { emailVerifiedAt: new Date() },
    });
  }

  /** Whether an active account holds a platform permission through its roles (re-checks). */
  async hasPlatformPermission(
    tx: TransactionClient,
    userId: string,
    permission: PermissionValue,
  ): Promise<boolean> {
    const user = await tx.user.findUnique({
      where: { id: userId },
      select: { status: true, roles: { select: { role: true } } },
    });
    if (!user || user.status !== 'ACTIVE') return false;
    return permissionsFor(user.roles.map((r) => r.role as Role)).has(permission);
  }

  async grantMerchantRole(tx: TransactionClient, userId: string): Promise<void> {
    await tx.userRoleGrant.createMany({
      data: [{ userId, role: 'MERCHANT' }],
      skipDuplicates: true,
    });
  }

  /**
   * Called when the user's last active membership ends: removes the role and ends their
   * merchant-web sessions (other clients, e.g. a customer app session, are untouched).
   */
  async revokeMerchantRole(
    tx: TransactionClient,
    userId: string,
    actor: { userId: string | null; context: RequestContext },
  ): Promise<void> {
    await this.sessions.lockAccount(tx, userId);
    await tx.userRoleGrant.deleteMany({ where: { userId, role: 'MERCHANT' } });
    const sessions = await tx.userSession.findMany({
      where: { userId, clientType: 'MERCHANT_WEB', revokedAt: null },
      select: { id: true },
    });
    for (const s of sessions) {
      await this.sessions.revoke(s.id, 'MERCHANT_MEMBERSHIP_ENDED', actor, tx);
    }
  }
}
