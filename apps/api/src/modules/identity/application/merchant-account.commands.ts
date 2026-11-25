import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import { normalizeEmail } from '../domain/identifiers.js';
import { assertAcceptablePassword } from '../domain/password-policy.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import type { RequestContext } from './principal.js';
import { SessionService } from './session.service.js';

/**
 * Commands the merchants module runs inside ITS OWN transaction (AGENTS §2: no access to identity
 * tables from outside). The MERCHANT role is derived from active memberships (ADR-0011): it is
 * granted and revoked only here, never through the admin role endpoints, and it grants no data
 * permissions — it only lets the account open a MERCHANT_WEB session.
 */
@Injectable()
export class MerchantAccountCommands {
  constructor(
    private readonly hasher: PasswordHasher,
    private readonly sessions: SessionService,
  ) {}

  /** Hash outside the transaction (argon2 is deliberately slow). */
  async preparePassword(email: string, password: string): Promise<string> {
    assertAcceptablePassword(password, [normalizeEmail(email)]);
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
        'An account with this email already exists. Sign in and accept the invitation.',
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

  async emailOf(tx: TransactionClient, userId: string): Promise<string | null> {
    const user = await tx.user.findUnique({ where: { id: userId }, select: { email: true } });
    return user?.email ?? null;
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
