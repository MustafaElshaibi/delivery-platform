import { Injectable } from '@nestjs/common';
import { accessRefusal, DomainError } from '../../../common/errors/domain-error.js';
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
 * - member in scope but missing the capability → 403 `FORBIDDEN`;
 * - merchant SUSPENDED (writes) or REJECTED (everything) → 403 `MERCHANT_NOT_ACTIVE`.
 */
@Injectable()
export class MembershipAccess {
  constructor(private readonly prisma: PrismaService) {}

  async forMerchant(
    userId: string,
    merchantId: string,
    capability: MerchantCapability,
    opts: { write: boolean },
    db: TransactionClient = this.prisma,
  ): Promise<MemberContext> {
    const member = await this.load(db, userId, merchantId);
    if (!member) throw accessRefusal(merchantNotFound());
    this.check(member, capability, opts.write);
    return member;
  }

  async forStore(
    userId: string,
    storeId: string,
    capability: MerchantCapability,
    /** `notFound`: the caller's own 404, when it reached the store through another resource. */
    opts: { write: boolean; notFound?: () => DomainError },
    db: TransactionClient = this.prisma,
  ): Promise<MemberContext> {
    const notFound = opts.notFound ?? storeNotFound;
    const store = await db.store.findUnique({
      where: { id: storeId },
      select: { merchantId: true },
    });
    if (!store) throw notFound();
    const member = await this.load(db, userId, store.merchantId);
    if (!member || !(member.allBranches || member.storeIds.includes(storeId))) {
      throw accessRefusal(notFound());
    }
    this.check(member, capability, opts.write, opts.notFound);
    return member;
  }

  /** Every active membership of a user (for the portal's merchant/branch picker). */
  /**
   * Every store the account works at through an active membership: the listed branches, or all
   * of the merchant's stores for an all-branches member. Used to join realtime store rooms.
   */
  async storeIdsFor(userId: string): Promise<string[]> {
    const members = await this.listFor(userId);
    const everyBranch = members.filter((m) => m.allBranches).map((m) => m.merchantId);
    const all = everyBranch.length
      ? await this.prisma.store.findMany({
          where: { merchantId: { in: everyBranch } },
          select: { id: true },
        })
      : [];
    return [...new Set([...members.flatMap((m) => m.storeIds), ...all.map((s) => s.id)])];
  }

  async listFor(userId: string): Promise<MemberContext[]> {
    const rows = await this.prisma.merchantMember.findMany({
      where: { userId, status: 'ACTIVE', merchant: { status: { not: 'REJECTED' } } },
      include: { stores: { select: { storeId: true } }, merchant: { select: { status: true } } },
      orderBy: { createdAt: 'asc' },
    });
    return rows.map((m) => ({
      memberId: m.id,
      merchantId: m.merchantId,
      merchantStatus: m.merchant.status,
      role: m.role,
      allBranches: m.allBranches,
      storeIds: m.stores.map((s) => s.storeId),
    }));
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
    member: MemberContext,
    capability: MerchantCapability,
    write: boolean,
    notFound: () => DomainError = merchantNotFound,
  ): void {
    if (member.merchantStatus === 'REJECTED') throw accessRefusal(notFound());
    if (!merchantAllows(member.merchantStatus, write)) {
      throw new DomainError(
        'FORBIDDEN',
        'MERCHANT_NOT_ACTIVE',
        'This merchant is suspended; changes are not allowed.',
      );
    }
    if (!hasCapability(member.role, capability)) {
      throw new DomainError('FORBIDDEN', 'FORBIDDEN', 'You do not have permission to do this.');
    }
  }
}
