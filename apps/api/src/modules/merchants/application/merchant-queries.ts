import { Injectable } from '@nestjs/common';
import { nameSpellings } from '../../../common/search/name-spellings.js';
import { escapeLike } from '../../../common/search/search-terms.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { hasCapability, merchantAllows } from '../domain/merchant-rules.js';

/** Who sells at a branch, as the platform holds the names now. */
export interface SellerNames {
  storeName: string;
  storeNameAr: string | null;
  merchantName: string;
  merchantNameAr: string | null;
}

/** Facts other modules need about a branch without reading merchant tables (AGENTS.md §2). */
export interface StoreContext {
  storeId: string;
  merchantId: string;
  marketId: string;
  cityId: string;
  storeStatus: 'ACTIVE' | 'PAUSED' | 'CLOSED' | 'SUSPENDED';
  merchantStatus: 'PENDING_REVIEW' | 'ACTIVE' | 'SUSPENDED' | 'REJECTED';
  /** store_types.code */
  kind: string;
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  inventoryMode: 'AVAILABILITY_ONLY' | 'TRACKED';
  prepTimeMinutes: number;
  /** Minimum items subtotal (minor units), null = none. */
  minimumOrderMinor: bigint | null;
  location: { lat: number; lng: number };
}

export interface StoreSummary {
  id: string;
  name: string;
  nameAr: string | null;
  status: StoreContext['storeStatus'];
}

export interface ChoiceFilter {
  marketId?: string;
  /** Part of either name. */
  q?: string;
  /** The last row already shown. */
  after?: string;
  /** Only these. */
  only?: readonly string[];
}

const inMarket = (f: ChoiceFilter) => ({
  ...(f.marketId ? { marketId: f.marketId } : {}),
});

const namedLike = (q: string | undefined) => {
  const typed = q?.trim();
  if (!typed) return {};
  return {
    OR: nameSpellings(typed).flatMap((spelling) => {
      const like = { contains: escapeLike(spelling), mode: 'insensitive' as const };
      return [{ name: like }, { nameAr: like }];
    }),
  };
};

const pageAfter = (after: string | undefined, take: number) => ({
  orderBy: [{ name: 'asc' as const }, { id: 'asc' as const }],
  take,
  ...(after ? { cursor: { id: after }, skip: 1 } : {}),
});

@Injectable()
export class MerchantQueries {
  constructor(private readonly prisma: PrismaService) {}

  async storeContext(
    storeId: string,
    db: TransactionClient = this.prisma,
  ): Promise<StoreContext | null> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      include: { merchant: { select: { marketId: true, status: true } } },
    });
    if (!s) return null;
    return {
      storeId: s.id,
      merchantId: s.merchantId,
      marketId: s.merchant.marketId,
      cityId: s.cityId,
      storeStatus: s.status,
      merchantStatus: s.merchant.status,
      kind: s.kind,
      deliveryMode: s.deliveryMode,
      inventoryMode: s.inventoryMode,
      prepTimeMinutes: s.prepTimeMinutes,
      minimumOrderMinor: s.minimumOrderMinor,
      location: { lat: s.latitude, lng: s.longitude },
    };
  }

  /** Whether the branch's type sells food: the shorter limit for item claims (D-074i). */
  async sellsFood(storeId: string, db: TransactionClient = this.prisma): Promise<boolean> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      select: { storeType: { select: { sellsFood: true } } },
    });
    // Unknown: the shorter limit.
    return s?.storeType.sellsFood ?? true;
  }

  /**
   * The accounts that may answer a branch's orders now: active members with `orders.handle`
   * whose scope includes it, at a merchant that may still act (T-ORDER-016). For telling them
   * about an order; it grants nothing, and every read and action is checked again.
   */
  async orderHandlers(storeId: string, db: TransactionClient = this.prisma): Promise<string[]> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      select: { merchantId: true, merchant: { select: { status: true } } },
    });
    if (!s || !merchantAllows(s.merchant.status, true, 'orders.handle')) return [];
    const members = await db.merchantMember.findMany({
      where: {
        merchantId: s.merchantId,
        status: 'ACTIVE',
        OR: [{ allBranches: true }, { stores: { some: { storeId } } }],
      },
      select: { userId: true, role: true },
    });
    return members.filter((m) => hasCapability(m.role, 'orders.handle')).map((m) => m.userId);
  }

  /** Name and phone of each branch, for staff who may see merchant contacts. */
  async storeContacts(
    storeIds: string[],
  ): Promise<Map<string, { name: string; phone: string | null }>> {
    const rows = await this.prisma.store.findMany({
      where: { id: { in: storeIds } },
      select: { id: true, name: true, phone: true },
    });
    return new Map(rows.map((s) => [s.id, { name: s.name, phone: s.phone }]));
  }

  async sellerNames(
    storeId: string,
    db: TransactionClient = this.prisma,
  ): Promise<SellerNames | null> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      select: { name: true, nameAr: true, merchant: { select: { name: true, nameAr: true } } },
    });
    if (!s) return null;
    return {
      storeName: s.name,
      storeNameAr: s.nameAr,
      merchantName: s.merchant.name,
      merchantNameAr: s.merchant.nameAr,
    };
  }

  /** Names and status of these branches, with their market, for another module's admin screens. */
  async storeSummaries(
    storeIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, StoreSummary>> {
    if (storeIds.length === 0) return new Map();
    const rows = await db.store.findMany({
      where: { id: { in: [...storeIds] } },
      select: { id: true, name: true, nameAr: true, status: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** A market's branches that are not closed for good, by name; `q` narrows by either name. */
  async storesOfMarket(marketId: string, q: string | undefined, take: number) {
    return this.prisma.store.findMany({
      where: {
        merchant: { marketId },
        status: { not: 'CLOSED' },
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { nameAr: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      select: { id: true, name: true, nameAr: true, status: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take,
    });
  }

  /** Whether customers must not see this branch's exact address or point (its type says so). */
  async hidesAddress(storeId: string, db: TransactionClient = this.prisma): Promise<boolean> {
    const s = await db.store.findUnique({
      where: { id: storeId },
      select: { storeType: { select: { hidesAddress: true } } },
    });
    return s?.storeType.hidesAddress ?? true;
  }

  /** Every branch of a city, closed ones included, for figures about the past. */
  async storeIdsOfCity(cityId: string): Promise<string[]> {
    const rows = await this.prisma.store.findMany({ where: { cityId }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  /** A merchant's branches (id order), with what a courier's branch scope needs. */
  async branches(
    merchantId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ id: string; name: string; cityId: string }[]> {
    return db.store.findMany({
      where: { merchantId },
      orderBy: { id: 'asc' },
      select: { id: true, name: true, cityId: true },
    });
  }

  /** Whether any branch of the merchant delivers with its own couriers (D-014). */
  async usesOwnCouriers(merchantId: string, db: TransactionClient = this.prisma): Promise<boolean> {
    const branch = await db.store.findFirst({
      where: { merchantId, deliveryMode: { not: 'PLATFORM_ONLY' } },
      select: { id: true },
    });
    return branch !== null;
  }

  /** Name and whether a branch uses the merchant's own couriers, for these merchants. */
  async courierUse(
    merchantIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, { name: string; usesOwnCouriers: boolean }>> {
    const rows = await db.merchant.findMany({
      where: { id: { in: [...merchantIds] } },
      select: {
        id: true,
        name: true,
        stores: {
          where: { deliveryMode: { not: 'PLATFORM_ONLY' } },
          select: { id: true },
          take: 1,
        },
      },
    });
    return new Map(rows.map((m) => [m.id, { name: m.name, usesOwnCouriers: m.stores.length > 0 }]));
  }

  /** Name, market and status of a merchant, or null when it does not exist. */
  async merchantSummary(
    merchantId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ name: string; marketId: string; status: StoreContext['merchantStatus'] } | null> {
    return db.merchant.findUnique({
      where: { id: merchantId },
      select: { name: true, marketId: true, status: true },
    });
  }

  /** Settlement market of a merchant, or null when it does not exist. */
  async merchantMarket(
    merchantId: string,
    db: TransactionClient = this.prisma,
  ): Promise<string | null> {
    const m = await db.merchant.findUnique({
      where: { id: merchantId },
      select: { marketId: true },
    });
    return m?.marketId ?? null;
  }

  /** Merchants for staff pickers (policy scopes). */
  async merchantDirectory(): Promise<{ id: string; name: string; marketId: string }[]> {
    return this.prisma.merchant.findMany({
      orderBy: { name: 'asc' },
      take: 1000,
      select: { id: true, name: true, marketId: true },
    });
  }

  /** Branches for staff pickers (policy scopes): name, merchant, city and market. */
  async storeDirectory(): Promise<
    { id: string; name: string; merchantName: string; cityId: string; marketId: string }[]
  > {
    const rows = await this.prisma.store.findMany({
      orderBy: [{ merchant: { name: 'asc' } }, { name: 'asc' }],
      take: 1000,
      select: {
        id: true,
        name: true,
        cityId: true,
        merchant: { select: { name: true, marketId: true } },
      },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      merchantName: r.merchant.name,
      cityId: r.cityId,
      marketId: r.merchant.marketId,
    }));
  }

  /** One page of merchants for a staff picker, A to Z; `after` is the last one seen. */
  async merchantChoices(filter: ChoiceFilter, take: number) {
    return this.prisma.merchant.findMany({
      where: {
        ...inMarket(filter),
        ...namedLike(filter.q),
        ...(filter.only ? { id: { in: [...filter.only] } } : {}),
      },
      ...pageAfter(filter.after, take),
      select: { id: true, name: true, nameAr: true, status: true, marketId: true },
    });
  }

  /** One page of branches for a staff picker, A to Z, with the merchant's names. */
  async storeChoices(filter: ChoiceFilter & { merchantId?: string }, take: number) {
    const named = namedLike(filter.q);
    return this.prisma.store.findMany({
      where: {
        merchant: { ...inMarket(filter) },
        ...(filter.merchantId ? { merchantId: filter.merchantId } : {}),
        ...(filter.only ? { id: { in: [...filter.only] } } : {}),
        ...(named.OR ? { OR: [...named.OR, { merchant: { OR: named.OR } }] } : {}),
      },
      ...pageAfter(filter.after, take),
      select: {
        id: true,
        name: true,
        nameAr: true,
        status: true,
        merchant: { select: { name: true, nameAr: true, marketId: true } },
      },
    });
  }

  /** Both names of these merchants, for documents written in one language. */
  async merchantBothNames(
    merchantIds: readonly string[],
  ): Promise<Map<string, { name: string; nameAr: string | null }>> {
    const rows = await this.prisma.merchant.findMany({
      where: { id: { in: [...new Set(merchantIds)] } },
      select: { id: true, name: true, nameAr: true },
    });
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** The branches of a market with their places, for the dispatch map. */
  async storesOnMap(marketId: string, take: number) {
    const rows = await this.prisma.store.findMany({
      where: { merchant: { marketId }, status: { not: 'CLOSED' } },
      orderBy: { id: 'asc' },
      take,
      select: {
        id: true,
        name: true,
        latitude: true,
        longitude: true,
        status: true,
        storeType: { select: { icon: true } },
      },
    });
    return rows.map(({ latitude, longitude, storeType, ...s }) => ({
      ...s,
      icon: storeType.icon,
      lat: latitude,
      lng: longitude,
    }));
  }

  /** Merchant names for staff finance lists (one query for a page). */
  async merchantNames(
    merchantIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, string>> {
    const rows = await db.merchant.findMany({
      where: { id: { in: [...new Set(merchantIds)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }

  /** Branch names for lists (orders, receipts). */
  /** Minutes the branch usually needs to prepare an order. */
  async prepTimeMinutes(
    storeId: string,
    db: TransactionClient = this.prisma,
  ): Promise<number | undefined> {
    const row = await db.store.findUnique({
      where: { id: storeId },
      select: { prepTimeMinutes: true },
    });
    return row?.prepTimeMinutes;
  }

  async storeNames(
    storeIds: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, string>> {
    const rows = await db.store.findMany({
      where: { id: { in: [...new Set(storeIds)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((r) => [r.id, r.name]));
  }
}
