import { Inject, Injectable, type OnModuleInit } from '@nestjs/common';
import { accessRefusal, DomainError } from '../../../common/errors/domain-error.js';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import {
  hasCapability,
  type MerchantCapability,
  merchantAllows,
  type MerchantRoleValue,
  type MerchantStatusValue,
} from '../domain/merchant-rules.js';
import {
  type MerchantOwnershipPort,
  MerchantOwnershipRegistry,
  type Principal,
} from '../../identity/identity.public.js';

/** The caller as membership needs them: taken from the request's principal, never cached. */
export type MemberPrincipal = Pick<Principal, 'userId' | 'mfaVerified' | 'stepUpMethod'>;

export interface MemberContext {
  memberId: string;
  merchantId: string;
  merchantStatus: MerchantStatusValue;
  role: MerchantRoleValue;
  allBranches: boolean;
  storeIds: string[];
}

export const merchantNotFound = () =>
  new DomainError('NOT_FOUND', 'MERCHANT_NOT_FOUND', 'Merchant not found.');
export const storeNotFound = () =>
  new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'Store not found.');

/**
 * The single authority for merchant-portal access (T-AUTH-006, D-022): membership, merchant
 * status, branch scope and capability are checked on every request (no cache).
 *
 * - not a member, removed, or branch outside the member's scope → **404** (no existence leak);
 * - an OWNER whose account has no second factor, or whose session did not verify it → 403
 *   `MFA_REQUIRED` (D-061a; `MERCHANT_OWNER_MFA_REQUIRED`), whatever application they use;
 * - member in scope but missing the capability → 403 `FORBIDDEN`;
 * - merchant SUSPENDED (writes), REJECTED (everything) or PENDING_REVIEW (inviting, couriers) →
 *   403 `MERCHANT_NOT_ACTIVE`.
 */
@Injectable()
export class MembershipAccess implements MerchantOwnershipPort, OnModuleInit {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ownership: MerchantOwnershipRegistry,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  onModuleInit(): void {
    this.ownership.register(this);
  }

  async isMerchantOwner(userId: string, db: TransactionClient): Promise<boolean> {
    const owned = await db.merchantMember.findFirst({
      where: { userId, role: 'OWNER', status: 'ACTIVE', merchant: { status: { not: 'REJECTED' } } },
      select: { id: true },
    });
    return owned !== null;
  }

  async forMerchant(
    who: MemberPrincipal,
    merchantId: string,
    capability: MerchantCapability,
    opts: { write: boolean },
    db: TransactionClient = this.prisma,
  ): Promise<MemberContext> {
    const member = await this.load(db, who.userId, merchantId);
    if (!member) throw accessRefusal(merchantNotFound());
    this.check(who, member, capability, opts.write);
    return member;
  }

  async forStore(
    who: MemberPrincipal,
    storeId: string,
    capability: MerchantCapability,
    /** `notFound`: the caller's own 404, when it reached the store through another resource. */
    opts: { write: boolean; notFound?: () => DomainError },
    db: TransactionClient = this.prisma,
  ): Promise<MemberContext> {
    const notFound = opts.notFound ?? storeNotFound;
    const member = await this.branchMember(who.userId, storeId, db);
    if (!member) throw notFound();
    if (member === 'OUT_OF_SCOPE') throw accessRefusal(notFound());
    this.check(who, member, capability, opts.write, opts.notFound);
    return member;
  }

  /**
   * Whether ANOTHER account's membership reaches a branch, for platform staff acting about that
   * person (a support ticket opened for them). A fact about them, never the caller's authority:
   * anything a member does themself goes through `forStore`.
   */
  async relatesToStore(
    userId: string,
    storeId: string,
    capability: MerchantCapability,
    db: TransactionClient = this.prisma,
  ): Promise<boolean> {
    const member = await this.branchMember(userId, storeId, db);
    return (
      member !== null &&
      member !== 'OUT_OF_SCOPE' &&
      member.merchantStatus !== 'REJECTED' &&
      hasCapability(member.role, capability)
    );
  }

  /**
   * Every store the caller works at through a usable membership: the listed branches, or all of
   * the merchant's stores for an all-branches member. Used to join realtime store rooms.
   */
  async storeIdsFor(who: MemberPrincipal): Promise<string[]> {
    const members = await this.listFor(who);
    const everyBranch = members.filter((m) => m.allBranches).map((m) => m.merchantId);
    const all = everyBranch.length
      ? await this.prisma.store.findMany({
          where: { merchantId: { in: everyBranch } },
          select: { id: true },
        })
      : [];
    return [...new Set([...members.flatMap((m) => m.storeIds), ...all.map((s) => s.id)])];
  }

  /**
   * The branches where the caller holds [capability] and may use it now (for a list across
   * branches). The same rules as `forStore`; a single branch is still checked there.
   */
  async storeIdsWith(
    who: MemberPrincipal,
    capability: MerchantCapability,
    opts: { write: boolean },
  ): Promise<string[]> {
    const members = (await this.listFor(who)).filter(
      (m) =>
        merchantAllows(m.merchantStatus, opts.write, capability) &&
        hasCapability(m.role, capability),
    );
    const everyBranch = members.filter((m) => m.allBranches).map((m) => m.merchantId);
    const all = everyBranch.length
      ? await this.prisma.store.findMany({
          where: { merchantId: { in: everyBranch } },
          select: { id: true },
        })
      : [];
    const listed = members.filter((m) => !m.allBranches).flatMap((m) => m.storeIds);
    return [...new Set([...listed, ...all.map((s) => s.id)])];
  }

  /** Every usable active membership (for the portal's merchant/branch picker). */
  async listFor(who: MemberPrincipal): Promise<MemberContext[]> {
    const rows = await this.prisma.merchantMember.findMany({
      where: { userId: who.userId, status: 'ACTIVE', merchant: { status: { not: 'REJECTED' } } },
      include: { stores: { select: { storeId: true } }, merchant: { select: { status: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows
      .filter((m) => !this.lacksSecondFactor(who, m.role))
      .map((m) => ({
        memberId: m.id,
        merchantId: m.merchantId,
        merchantStatus: m.merchant.status,
        role: m.role,
        allBranches: m.allBranches,
        storeIds: m.stores.map((s) => s.storeId),
      }));
  }

  private lacksSecondFactor(who: MemberPrincipal, role: MerchantRoleValue): boolean {
    return role === 'OWNER' && this.env.MERCHANT_OWNER_MFA_REQUIRED && !who.mfaVerified;
  }

  /** Null: no such store or not a member. */
  private async branchMember(
    userId: string,
    storeId: string,
    db: TransactionClient,
  ): Promise<MemberContext | 'OUT_OF_SCOPE' | null> {
    const store = await db.store.findUnique({
      where: { id: storeId },
      select: { merchantId: true },
    });
    if (!store) return null;
    const member = await this.load(db, userId, store.merchantId);
    if (!member || !(member.allBranches || member.storeIds.includes(storeId))) {
      return 'OUT_OF_SCOPE';
    }
    return member;
  }

  private async load(
    db: TransactionClient,
    userId: string,
    merchantId: string,
  ): Promise<MemberContext | null> {
    const m = await db.merchantMember.findUnique({
      where: { merchantId_userId: { merchantId, userId } },
      include: { stores: { select: { storeId: true } }, merchant: { select: { status: true } } },
    });
    if (!m || m.status !== 'ACTIVE') return null;
    return {
      memberId: m.id,
      merchantId: m.merchantId,
      merchantStatus: m.merchant.status,
      role: m.role,
      allBranches: m.allBranches,
      storeIds: m.stores.map((s) => s.storeId),
    };
  }

  private check(
    who: MemberPrincipal,
    member: MemberContext,
    capability: MerchantCapability,
    write: boolean,
    notFound: () => DomainError = merchantNotFound,
  ): void {
    if (member.merchantStatus === 'REJECTED') throw accessRefusal(notFound());
    if (this.lacksSecondFactor(who, member.role)) {
      throw new DomainError(
        'FORBIDDEN',
        'MFA_REQUIRED',
        'Owners need multi-factor authentication for this.',
        [
          {
            field: 'mfa',
            issue: who.stepUpMethod === 'totp' ? 'PENDING_VERIFICATION' : 'ENROLLMENT_REQUIRED',
          },
        ],
      );
    }
    if (!merchantAllows(member.merchantStatus, write, capability)) {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_NOT_ACTIVE',
        member.merchantStatus === 'PENDING_REVIEW'
          ? 'This merchant is waiting for review; this is possible after approval.'
          : 'This merchant is suspended; changes are not allowed.',
      );
    }
    if (!hasCapability(member.role, capability)) {
      throw new DomainError('FORBIDDEN', 'FORBIDDEN', 'You do not have permission to do this.');
    }
  }
}
