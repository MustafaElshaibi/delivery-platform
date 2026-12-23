import { sealForOutbox } from '../../../common/security/outbox-seal.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { OutboxWriter } from '../../../platform/messaging/outbox.writer.js';
import { MERCHANT_INVITATION_CREATED_EVENT } from './email.events.js';
import { Inject, Injectable } from '@nestjs/common';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { createHash, randomBytes } from 'node:crypto';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  MerchantAccountCommands,
  normalizeEmail,
  Permission,
  type Principal,
  type RequestContext,
} from '../../identity/identity.public.js';
import { cleanText, hasCapability, type MerchantRoleValue } from '../domain/merchant-rules.js';

export interface InvitationInput {
  email: string;
  role: MerchantRoleValue;
  allBranches?: boolean;
  storeIds?: string[];
}

export interface IssuedInvitation {
  invitationId: string;
  email: string;
  role: MerchantRoleValue;
  expiresAt: Date;
  /** Shown ONCE; only its SHA-256 is stored. */
  token: string;
}

export interface MemberView {
  id: string;
  userId: string;
  displayName: string;
  email: string | null;
  role: MerchantRoleValue;
  allBranches: boolean;
  storeIds: string[];
}

export interface PendingInvitationView {
  id: string;
  email: string;
  role: MerchantRoleValue;
  allBranches: boolean;
  storeIds: string[];
  expiresAt: Date;
}

const hashToken = (token: string) => createHash('sha256').update(token).digest('hex');
const invitationInvalid = () =>
  new DomainError(
    'RULE_VIOLATION',
    'INVITATION_NOT_VALID',
    'This invitation is not valid. It may have expired, been used or been replaced.',
  );
const emailNotVerified = () =>
  new DomainError(
    'RULE_VIOLATION',
    'EMAIL_NOT_VERIFIED',
    'Your email is not verified. Accept the invitation from the invitation page instead.',
  );

type InvitationRow = {
  id: string;
  merchantId: string;
  email: string;
  role: MerchantRoleValue;
  allBranches: boolean;
  storeIds: string[];
  createdById: string;
};

/**
 * Merchant memberships and invitations (T-MERCHANT-004, T-AUTH-006, D-022, ADR-0011).
 *
 * Invariants:
 * - an invitation is single-use (conditional update), expires, and a new one for the same
 *   email revokes the previous;
 * - owners always cover all branches; owners invite only MANAGER/STAFF; the first OWNER is
 *   invited by platform staff;
 * - a merchant always keeps at least one active OWNER (serialised per merchant);
 * - the derived MERCHANT role exists exactly while the user has an active membership
 *   (serialised per user), and losing it ends merchant-web sessions;
 * - at acceptance the invitation is re-checked (D-022): the merchant is not suspended or
 *   rejected, every branch in its scope still belongs to the merchant and is not closed, and
 *   the inviter may still invite for that role;
 * - an existing account accepts only with proven ownership of the invited email (T-AUTH-019).
 */
@Injectable()
export class MembershipService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly accounts: MerchantAccountCommands,
    private readonly audit: AuditLogService,
    private readonly policies: PolicyResolver,
    private readonly outbox: OutboxWriter,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  async invite(
    merchantId: string,
    input: InvitationInput,
    actor: { principal: Principal; ctx: RequestContext; asPlatformStaff: boolean },
  ): Promise<IssuedInvitation> {
    const email = normalizeEmail(input.email);
    if (!actor.asPlatformStaff && input.role === 'OWNER') {
      throw new DomainError('FORBIDDEN', 'FORBIDDEN', 'Only platform staff can invite an owner.');
    }
    const allBranches = input.role === 'OWNER' ? true : (input.allBranches ?? false);
    const storeIds = allBranches ? [] : [...new Set(input.storeIds ?? [])];
    if (!allBranches && storeIds.length === 0) {
      throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Choose at least one branch.', [
        { field: 'storeIds', issue: 'required unless allBranches is true' },
      ]);
    }
    const token = randomBytes(32).toString('base64url');
    const { validityHours } = await this.policies.require('merchant.invitation', {});
    const expiresAt = new Date(Date.now() + validityHours * 3600_000);

    return this.prisma.$transaction(async (tx) => {
      const merchant = await tx.merchant.findUnique({
        where: { id: merchantId },
        select: { status: true },
      });
      if (!merchant || merchant.status === 'REJECTED') {
        throw new DomainError('NOT_FOUND', 'MERCHANT_NOT_FOUND', 'Merchant not found.');
      }
      if (storeIds.length > 0) {
        const owned = await tx.store.count({ where: { merchantId, id: { in: storeIds } } });
        if (owned !== storeIds.length) {
          throw new DomainError(
            'INVALID_INPUT',
            'VALIDATION_FAILED',
            'A branch does not belong to this merchant.',
            [{ field: 'storeIds', issue: 'unknown branch' }],
          );
        }
      }
      // Re-inviting replaces any pending invitation for the same email.
      await tx.merchantInvitation.updateMany({
        where: { merchantId, email, acceptedAt: null, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      const invitation = await tx.merchantInvitation.create({
        data: {
          merchantId,
          email,
          role: input.role,
          allBranches,
          storeIds,
          tokenHash: hashToken(token),
          expiresAt,
          createdById: actor.principal.userId,
        },
      });
      await this.record(tx, actor, 'merchant.member_invited', merchantId, {
        invitationId: invitation.id,
        role: input.role,
        allBranches,
        storeCount: storeIds.length,
      });
      await this.outbox.append(tx, {
        eventType: MERCHANT_INVITATION_CREATED_EVENT,
        aggregateType: 'merchant_invitation',
        aggregateId: invitation.id,
        payload: {
          invitationId: invitation.id,
          sealedToken: sealForOutbox(this.env.OTP_HMAC_SECRET, token),
        },
      });
      return { invitationId: invitation.id, email, role: input.role, expiresAt, token };
    });
  }

  /** Public: the invitee has no account yet and creates one with the invitation. */
  async acceptWithNewAccount(
    input: { token: string; password: string; displayName: string },
    ctx: RequestContext,
  ): Promise<{ userId: string; merchantId: string }> {
    const displayName = cleanText(input.displayName, 'displayName', 1, 80);
    const pending = await this.prisma.merchantInvitation.findUnique({
      where: { tokenHash: hashToken(input.token) },
    });
    if (!pending) throw invitationInvalid();
    const passwordHash = await this.accounts.preparePassword(
      pending.email,
      input.password,
      displayName,
    );
    return this.prisma.$transaction(async (tx) => {
      const invitation = await this.consume(tx, input.token);
      await this.revalidate(tx, invitation);
      const userId = await this.accounts.createInvitedAccount(tx, {
        email: invitation.email,
        passwordHash,
        displayName,
      });
      await this.activateMembership(tx, invitation, userId);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'merchant.invitation_accepted',
          resourceType: 'merchant',
          resourceId: invitation.merchantId,
          requestId: ctx.requestId ?? null,
          metadata: { invitationId: invitation.id, newAccount: true },
        },
        tx,
      );
      return { userId, merchantId: invitation.merchantId };
    });
  }

  /** Signed-in: an existing account accepts; its email must match the invitation. */
  async acceptAsExistingUser(
    userId: string,
    token: string,
    ctx: RequestContext,
  ): Promise<{ merchantId: string }> {
    return this.prisma.$transaction(async (tx) => {
      const pending = await tx.merchantInvitation.findUnique({
        where: { tokenHash: hashToken(token) },
      });
      const account = await this.accounts.emailOf(tx, userId);
      if (!pending || !account || normalizeEmail(account.email) !== pending.email) {
        throw invitationInvalid();
      }
      if (!account.verified) throw emailNotVerified();
      const invitation = await this.consume(tx, token);
      await this.revalidate(tx, invitation);
      await this.activateMembership(tx, invitation, userId);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'merchant.invitation_accepted',
          resourceType: 'merchant',
          resourceId: invitation.merchantId,
          requestId: ctx.requestId ?? null,
          metadata: { invitationId: invitation.id, newAccount: false, method: 'SIGNED_IN' },
        },
        tx,
      );
      return { merchantId: invitation.merchantId };
    });
  }

  /**
   * Existing account, step 1 (T-AUTH-019, public): the invitation is checked BEFORE any password
   * work, then identity checks the password of the account holding the invited email (login's
   * lockout) and sends a code to that mailbox. Returns the challenge to confirm.
   */
  async startExistingAccountAcceptance(
    input: { token: string; password: string },
    ctx: RequestContext,
  ): Promise<{ challengeId: string }> {
    const pending = await this.pendingByToken(input.token);
    return this.accounts.startInvitationProof(
      pending.email,
      input.password,
      ctx,
      pending.merchant.marketId,
    );
  }

  /**
   * Existing account, step 2 (public): the code proves the invited mailbox. In one transaction
   * the code and the invitation are consumed, the invitation is re-checked, the email is marked
   * verified, the membership and the MERCHANT role are granted, and the acceptance is audited.
   * No session is issued: the member then signs in to merchant web as usual (MFA if enrolled).
   */
  async acceptWithExistingAccount(
    input: { token: string; challengeId: string; code: string },
    ctx: RequestContext,
  ): Promise<{ merchantId: string }> {
    const pending = await this.pendingByToken(input.token);
    const { userId } = await this.accounts.checkInvitationProof(
      input.challengeId,
      input.code,
      pending.email,
    );
    return this.prisma.$transaction(async (tx) => {
      const invitation = await this.consume(tx, input.token);
      await this.revalidate(tx, invitation);
      await this.accounts.consumeInvitationProof(tx, input.challengeId, userId);
      await this.activateMembership(tx, invitation, userId);
      await this.audit.record(
        {
          actorType: 'USER',
          actorId: userId,
          action: 'merchant.invitation_accepted',
          resourceType: 'merchant',
          resourceId: invitation.merchantId,
          requestId: ctx.requestId ?? null,
          metadata: { invitationId: invitation.id, newAccount: false, method: 'EMAIL_CODE' },
        },
        tx,
      );
      return { merchantId: invitation.merchantId };
    });
  }

  async members(merchantId: string): Promise<MemberView[]> {
    return this.prisma.$transaction(async (tx) => {
      const rows = await tx.merchantMember.findMany({
        where: { merchantId, status: 'ACTIVE' },
        include: { stores: { select: { storeId: true } } },
        orderBy: { createdAt: 'asc' },
      });
      const profiles = await this.accounts.profiles(
        tx,
        rows.map((r) => r.userId),
      );
      return rows.map((m) => ({
        id: m.id,
        userId: m.userId,
        displayName: profiles.get(m.userId)?.displayName ?? '',
        email: profiles.get(m.userId)?.email ?? null,
        role: m.role,
        allBranches: m.allBranches,
        storeIds: m.stores.map((s) => s.storeId),
      }));
    });
  }

  async pendingInvitations(merchantId: string): Promise<PendingInvitationView[]> {
    const rows = await this.prisma.merchantInvitation.findMany({
      where: { merchantId, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      orderBy: { createdAt: 'desc' },
    });
    return rows.map((r) => ({
      id: r.id,
      email: r.email,
      role: r.role,
      allBranches: r.allBranches,
      storeIds: r.storeIds,
      expiresAt: r.expiresAt,
    }));
  }

  async removeMember(
    merchantId: string,
    memberId: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      await this.lock(tx, `merchant-owners:${merchantId}`);
      const member = await tx.merchantMember.findFirst({
        where: { id: memberId, merchantId, status: 'ACTIVE' },
      });
      if (!member) throw new DomainError('NOT_FOUND', 'MEMBER_NOT_FOUND', 'Member not found.');
      if (member.role === 'OWNER') {
        const owners = await tx.merchantMember.count({
          where: { merchantId, role: 'OWNER', status: 'ACTIVE' },
        });
        if (owners <= 1) {
          throw new DomainError(
            'RULE_VIOLATION',
            'LAST_OWNER',
            'A merchant must keep at least one owner.',
          );
        }
      }
      await tx.merchantMember.update({ where: { id: member.id }, data: { status: 'REMOVED' } });
      await this.syncMerchantRole(tx, member.userId, actor);
      const stores = await tx.store.findMany({ where: { merchantId }, select: { id: true } });
      await this.outbox.append(tx, {
        eventType: 'merchant.member_removed',
        aggregateType: 'merchant',
        aggregateId: merchantId,
        payload: { userId: member.userId, storeIds: stores.map((s) => s.id) },
      });
      await this.record(tx, actor, 'merchant.member_removed', merchantId, {
        memberId,
        userId: member.userId,
        role: member.role,
      });
    });
  }

  /** A pending (unused, not revoked, unexpired) invitation, or INVITATION_NOT_VALID. */
  private async pendingByToken(token: string) {
    const pending = await this.prisma.merchantInvitation.findUnique({
      where: { tokenHash: hashToken(token) },
      include: { merchant: { select: { marketId: true } } },
    });
    if (
      !pending ||
      pending.acceptedAt ||
      pending.revokedAt ||
      pending.expiresAt.getTime() <= Date.now()
    ) {
      throw invitationInvalid();
    }
    return pending;
  }

  /**
   * D-022: what made the invitation valid when it was issued must still hold at acceptance. A
   * suspended or rejected merchant gives MERCHANT_NOT_ACTIVE. A branch moved away or closed, or
   * an inviter who may no longer invite for this role, gives INVITATION_NOT_VALID (ask for a
   * new invitation).
   */
  private async revalidate(tx: TransactionClient, invitation: InvitationRow): Promise<void> {
    const merchant = await tx.merchant.findUnique({
      where: { id: invitation.merchantId },
      select: { status: true },
    });
    if (!merchant || merchant.status === 'SUSPENDED' || merchant.status === 'REJECTED') {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_NOT_ACTIVE',
        'This merchant is not active, so the invitation cannot be accepted now.',
      );
    }
    if (!invitation.allBranches) {
      const usable = await tx.store.count({
        where: {
          id: { in: invitation.storeIds },
          merchantId: invitation.merchantId,
          status: { not: 'CLOSED' },
        },
      });
      if (invitation.storeIds.length === 0 || usable !== invitation.storeIds.length) {
        throw invitationInvalid();
      }
    }
    // The inviter may still issue it: an owner of this merchant (never for the OWNER role), or
    // platform staff with merchants.manage. Checked by capability and permission, not role name.
    const inviter = await tx.merchantMember.findFirst({
      where: {
        merchantId: invitation.merchantId,
        userId: invitation.createdById,
        status: 'ACTIVE',
      },
      select: { role: true },
    });
    const asMember =
      invitation.role !== 'OWNER' &&
      inviter !== null &&
      hasCapability(inviter.role, 'members.manage');
    if (
      !asMember &&
      !(await this.accounts.hasPlatformPermission(
        tx,
        invitation.createdById,
        Permission.MERCHANTS_MANAGE,
      ))
    ) {
      throw invitationInvalid();
    }
  }

  /** Single-use consumption: exactly one concurrent accept succeeds. */
  private async consume(tx: TransactionClient, token: string) {
    const tokenHash = hashToken(token);
    const used = await tx.merchantInvitation.updateMany({
      where: { tokenHash, acceptedAt: null, revokedAt: null, expiresAt: { gt: new Date() } },
      data: { acceptedAt: new Date() },
    });
    if (used.count !== 1) throw invitationInvalid();
    return tx.merchantInvitation.findUniqueOrThrow({ where: { tokenHash } });
  }

  private async activateMembership(
    tx: TransactionClient,
    invitation: {
      id: string;
      merchantId: string;
      role: MerchantRoleValue;
      allBranches: boolean;
      storeIds: string[];
    },
    userId: string,
  ): Promise<void> {
    await this.lock(tx, `merchant-membership:${userId}`);
    const existing = await tx.merchantMember.findUnique({
      where: { merchantId_userId: { merchantId: invitation.merchantId, userId } },
    });
    if (existing?.status === 'ACTIVE') {
      throw new DomainError(
        'CONFLICT',
        'ALREADY_MEMBER',
        'You are already a member of this merchant.',
      );
    }
    const member = existing
      ? await tx.merchantMember.update({
          where: { id: existing.id },
          data: { status: 'ACTIVE', role: invitation.role, allBranches: invitation.allBranches },
        })
      : await tx.merchantMember.create({
          data: {
            merchantId: invitation.merchantId,
            userId,
            role: invitation.role,
            allBranches: invitation.allBranches,
          },
        });
    await tx.merchantMemberStore.deleteMany({ where: { memberId: member.id } });
    if (!invitation.allBranches && invitation.storeIds.length > 0) {
      await tx.merchantMemberStore.createMany({
        data: invitation.storeIds.map((storeId) => ({ memberId: member.id, storeId })),
      });
    }
    await tx.merchantInvitation.update({
      where: { id: invitation.id },
      data: { acceptedUserId: userId },
    });
    await this.accounts.grantMerchantRole(tx, userId);
  }

  /** Keeps the derived MERCHANT role in step with active memberships. */
  private async syncMerchantRole(
    tx: TransactionClient,
    userId: string,
    actor: { principal: Principal; ctx: RequestContext },
  ): Promise<void> {
    await this.lock(tx, `merchant-membership:${userId}`);
    const active = await tx.merchantMember.count({ where: { userId, status: 'ACTIVE' } });
    if (active === 0) {
      await this.accounts.revokeMerchantRole(tx, userId, {
        userId: actor.principal.userId,
        context: actor.ctx,
      });
    }
  }

  private async lock(tx: TransactionClient, key: string): Promise<void> {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${key}))`;
  }

  private record(
    tx: TransactionClient,
    actor: { principal: Principal; ctx: RequestContext },
    action: string,
    merchantId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.principal.userId,
        action,
        resourceType: 'merchant',
        resourceId: merchantId,
        requestId: actor.ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}
