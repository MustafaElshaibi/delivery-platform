import { STAFF_INVITED_EVENT } from './email.events.js';
import { Injectable } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { normalizeEmail } from '../domain/identifiers.js';
import {
  isPlatformRole,
  Permission,
  permissionToManageRole,
  type PermissionValue,
  type PlatformRole,
  type Role,
} from '../domain/permissions.js';
import { PasswordHasher } from '../infrastructure/password-hasher.js';
import { isUniqueViolation } from './auth.service.js';
import { MfaService } from './mfa.service.js';
import type { Principal, RequestContext } from './principal.js';
import { SecurityNotices } from './security-notices.js';
import { SessionService } from './session.service.js';

const forbidden = (message: string) => new DomainError('FORBIDDEN', 'FORBIDDEN', message);
const notFound = () => new DomainError('NOT_FOUND', 'USER_NOT_FOUND', 'The user was not found.');

/** How the person asking for a reset was identified; no document numbers are recorded. */
export const IDENTITY_CHECKS = ['IN_PERSON', 'KNOWN_MANAGER', 'ONBOARDING_DOCUMENTS'] as const;
export type IdentityCheck = (typeof IDENTITY_CHECKS)[number];

/**
 * Platform administration of accounts (D-017). Privilege-escalation rules:
 * - permissions, not role names, are checked (granting a platform role needs
 *   roles.platform.manage, which only SUPER_ADMIN has);
 * - nobody can change their own roles or status;
 * - acting on a platform staff account needs roles.platform.manage;
 * - the last active SUPER_ADMIN cannot be suspended or lose the role.
 */
@Injectable()
export class AdminUsersService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly sessions: SessionService,
    private readonly hasher: PasswordHasher,
    private readonly audit: AuditLogService,
    private readonly outbox: OutboxWriter,
    private readonly mfa: MfaService,
    private readonly notices: SecurityNotices,
  ) {}

  async getUser(actor: Principal, userId: string, context: RequestContext) {
    const user = await this.prisma.user.findUnique({
      where: { id: userId },
      include: { roles: true },
    });
    if (!user) throw notFound();
    // Staff access to personal data is accountable (plan §20.5).
    await this.audit.record({
      actorType: 'USER',
      actorId: actor.userId,
      action: 'admin.user_viewed',
      resourceType: 'user',
      resourceId: user.id,
      requestId: context.requestId ?? null,
    });
    return {
      id: user.id,
      displayName: user.displayName,
      phone: user.phone,
      phoneVerified: user.phoneVerifiedAt !== null,
      email: user.email,
      emailVerified: user.emailVerifiedAt !== null,
      status: user.status,
      roles: user.roles.map((r) => r.role),
      mfaEnabled: user.mfaEnabledAt !== null,
      locked: user.lockedUntil !== null && user.lockedUntil.getTime() > Date.now(),
      createdAt: user.createdAt,
    };
  }

  /**
   * Creates a platform staff account (email login). The account has no usable password: the
   * person sets one through the password-reset flow, which also proves control of the email.
   */
  async createStaff(
    actor: Principal,
    input: { email: string; displayName: string; role: PlatformRole },
    context: RequestContext,
  ): Promise<{ userId: string }> {
    this.requirePermission(actor, Permission.ROLES_PLATFORM_MANAGE);
    const email = normalizeEmail(input.email);
    const unusable = await this.hasher.hash(randomBytes(32).toString('base64url'));
    try {
      return await this.prisma.$transaction(async (tx) => {
        const user = await tx.user.create({
          data: {
            email,
            displayName: input.displayName.trim(),
            passwordHash: unusable,
            roles: { create: [{ role: input.role, grantedBy: actor.userId }] },
          },
          select: { id: true },
        });
        await this.record(tx, actor, 'admin.staff_created', user.id, context, { role: input.role });
        await this.outbox.append(tx, {
          eventType: STAFF_INVITED_EVENT,
          aggregateType: 'user',
          aggregateId: user.id,
          payload: { userId: user.id },
        });
        return { userId: user.id };
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainError(
          'CONFLICT',
          'IDENTIFIER_UNAVAILABLE',
          'This email is already in use.',
        );
      }
      throw error;
    }
  }

  async suspend(actor: Principal, userId: string, reason: string, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      const target = await this.loadTarget(tx, actor, userId);
      if (target.roles.includes('SUPER_ADMIN')) await this.assertNotLastSuperAdmin(tx, userId);
      const updated = await tx.user.updateMany({
        where: { id: userId, status: 'ACTIVE' },
        data: { status: 'SUSPENDED', suspendedReason: reason },
      });
      if (updated.count === 0) return; // already suspended: idempotent
      await this.sessions.revokeAllForUser(tx, userId, 'ACCOUNT_SUSPENDED', {
        userId: actor.userId,
        context,
      });
      await this.outbox.append(tx, {
        eventType: 'identity.user_suspended',
        aggregateType: 'user',
        aggregateId: userId,
        payload: { userId },
      });
      await this.record(tx, actor, 'user.suspended', userId, context, { reason });
    });
  }

  /**
   * Removes a lost second factor (D-061c): never one's own, with a reason and how the person's
   * identity was checked. The factor, its recovery codes and every session go in one
   * transaction with the audit row and the notice; the person then signs in with the password
   * and, if staff or a merchant owner, must enrol again before anything else.
   */
  async resetMfa(
    actor: Principal,
    userId: string,
    input: { reason: string; identityCheck: IdentityCheck },
    context: RequestContext,
  ) {
    this.requirePermission(actor, Permission.USERS_MFA_RESET);
    await this.prisma.$transaction(async (tx) => {
      // Before anything is read: a sign-in in progress is either ended too or comes after.
      await this.sessions.lockAccount(tx, userId);
      const target = await this.loadTarget(tx, actor, userId);
      if (!target.mfaEnabledAt) {
        throw new DomainError('CONFLICT', 'MFA_NOT_ENABLED', 'MFA is not enabled.');
      }
      await this.mfa.remove(tx, userId);
      await this.sessions.revokeAllForUser(tx, userId, 'MFA_RESET', {
        userId: actor.userId,
        context,
      });
      await this.notices.secondFactorReset(tx, target);
      await this.record(tx, actor, 'user.mfa_reset', userId, context, {
        reason: input.reason,
        identityCheck: input.identityCheck,
      });
    });
  }

  /**
   * Signs an account out everywhere without suspending it (ASVS 7.4.5). The revocation event
   * disconnects its realtime sockets and revokes the push tokens of those sessions.
   */
  async endSessions(actor: Principal, userId: string, reason: string, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      await this.loadTarget(tx, actor, userId);
      // With the account's lock, so a sign-in in progress is either ended too or comes after.
      await this.sessions.lockAccount(tx, userId);
      const ended = await this.sessions.revokeAllForUser(tx, userId, 'ENDED_BY_ADMIN', {
        userId: actor.userId,
        context,
      });
      await this.record(tx, actor, 'user.sessions_ended', userId, context, {
        reason,
        count: ended,
      });
    });
  }

  async activate(actor: Principal, userId: string, context: RequestContext) {
    await this.prisma.$transaction(async (tx) => {
      await this.loadTarget(tx, actor, userId);
      const updated = await tx.user.updateMany({
        where: { id: userId, status: 'SUSPENDED' },
        data: { status: 'ACTIVE', suspendedReason: null, failedLoginCount: 0, lockedUntil: null },
      });
      if (updated.count === 1) await this.record(tx, actor, 'user.activated', userId, context);
    });
  }

  async grantRole(actor: Principal, userId: string, role: Role, context: RequestContext) {
    this.requirePermission(actor, permissionToManageRole(role));
    await this.prisma.$transaction(async (tx) => {
      const target = await this.loadTarget(tx, actor, userId);
      if (isPlatformRole(role) && !target.email) {
        throw new DomainError(
          'RULE_VIOLATION',
          'EMAIL_REQUIRED',
          'Platform staff sign in with email; add an email to the account first.',
        );
      }
      const created = await tx.userRoleGrant.createMany({
        data: [{ userId, role, grantedBy: actor.userId }],
        skipDuplicates: true,
      });
      if (created.count === 1)
        await this.record(tx, actor, 'user.role_granted', userId, context, { role });
    });
  }

  async revokeRole(actor: Principal, userId: string, role: Role, context: RequestContext) {
    this.requirePermission(actor, permissionToManageRole(role));
    await this.prisma.$transaction(async (tx) => {
      await this.loadTarget(tx, actor, userId);
      if (role === 'SUPER_ADMIN') await this.assertNotLastSuperAdmin(tx, userId);
      await this.sessions.lockAccount(tx, userId);
      const deleted = await tx.userRoleGrant.deleteMany({ where: { userId, role } });
      if (deleted.count !== 1) return;
      await this.record(tx, actor, 'user.role_revoked', userId, context, { role });
      // Permissions are re-read on every request; the applications the role opened are closed.
      await this.sessions.revokeUnusable(tx, userId, 'ROLE_REVOKED', {
        userId: actor.userId,
        context,
      });
    });
  }

  private async loadTarget(tx: TransactionClient, actor: Principal, userId: string) {
    if (userId === actor.userId) {
      throw forbidden('You cannot change your own account status or roles.');
    }
    const user = await tx.user.findUnique({ where: { id: userId }, include: { roles: true } });
    if (!user) throw notFound();
    const roles = user.roles.map((r) => r.role as Role);
    if (roles.some(isPlatformRole)) {
      this.requirePermission(actor, Permission.ROLES_PLATFORM_MANAGE);
    }
    return { ...user, roles };
  }

  private async assertNotLastSuperAdmin(tx: TransactionClient, userId: string) {
    // Serialize changes to the super-admin set so two admins cannot remove each other.
    await tx.$queryRaw`SELECT pg_advisory_xact_lock(hashtext('identity:super-admins'))::text`;
    const others = await tx.userRoleGrant.count({
      where: { role: 'SUPER_ADMIN', userId: { not: userId }, user: { status: 'ACTIVE' } },
    });
    if (others === 0) {
      throw new DomainError(
        'RULE_VIOLATION',
        'LAST_SUPER_ADMIN',
        'The last active super administrator cannot be removed or suspended.',
      );
    }
  }

  private requirePermission(actor: Principal, permission: PermissionValue) {
    if (!actor.permissions.has(permission)) {
      throw forbidden('You do not have permission to perform this action.');
    }
  }

  private record(
    tx: TransactionClient,
    actor: Principal,
    action: string,
    userId: string,
    context: RequestContext,
    metadata: Record<string, unknown> = {},
  ) {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType: 'user',
        resourceId: userId,
        requestId: context.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}
