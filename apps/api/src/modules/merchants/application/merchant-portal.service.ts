import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type MerchantCapability,
  type MerchantRoleValue,
  usableCapabilities,
} from '../domain/merchant-rules.js';
import { MembershipAccess, type MemberPrincipal } from './membership-access.js';
import { StoreService, type StoreView } from './store.service.js';

export interface MembershipView {
  merchantId: string;
  merchantName: string;
  merchantStatus: string;
  role: MerchantRoleValue;
  capabilities: readonly MerchantCapability[];
  allBranches: boolean;
  stores: StoreView[];
}

/** Read models for the merchant portal. Capabilities are for UI only; the API enforces them. */
@Injectable()
export class MerchantPortalService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: MembershipAccess,
    private readonly stores: StoreService,
  ) {}

  async memberships(who: MemberPrincipal): Promise<MembershipView[]> {
    const members = await this.access.listFor(who);
    const merchants = await this.prisma.merchant.findMany({
      where: { id: { in: members.map((m) => m.merchantId) } },
      select: { id: true, name: true },
    });
    const nameOf = new Map(merchants.map((m) => [m.id, m.name]));
    return Promise.all(
      members.map(async (m) => ({
        merchantId: m.merchantId,
        merchantName: nameOf.get(m.merchantId) ?? '',
        merchantStatus: m.merchantStatus,
        role: m.role,
        capabilities: usableCapabilities(m.role, m.merchantStatus),
        allBranches: m.allBranches,
        stores: await this.stores.listForMerchant(
          m.merchantId,
          m.allBranches ? undefined : m.storeIds,
        ),
      })),
    );
  }
}
