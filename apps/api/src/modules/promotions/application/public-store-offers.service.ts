import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type FeedStoreView,
  PublicStores,
  storeNotVisible,
} from '../../merchants/merchants.public.js';

export interface PublicOffer {
  id: string;
  name: string;
  nameAr: string | null;
}

/**
 * What a customer is told about a branch's running offers: their names, nothing about money, who
 * pays or how much is left. Offers only some customers get (first order) or with nothing left are
 * not announced.
 */
@Injectable()
export class PublicStoreOffers {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
  ) {}

  async list(storeId: string): Promise<PublicOffer[]> {
    if (!(await this.stores.isVisible(storeId))) throw storeNotVisible();
    return (await this.running({ storeId })).map(toPublicOffer);
  }

  /**
   * The branches GET /stores would show at the point that have a running offer, each with its
   * newest one: open first, then nearest. The same visibility and coverage rules decide.
   */
  async near(
    point: { lat: number; lng: number },
    marketId?: string,
  ): Promise<{ store: FeedStoreView; offer: PublicOffer }[]> {
    const newest = new Map<string, PublicOffer>();
    for (const row of await this.running({ ...(marketId ? { marketId } : {}) })) {
      if (row.storeId && !newest.has(row.storeId)) newest.set(row.storeId, toPublicOffer(row));
    }
    const stores = await this.stores.among(point, [...newest.keys()], marketId);
    return stores.map((store) => ({ store, offer: newest.get(store.id)! }));
  }

  /** Newest first; without those only some customers get and those with nothing left. */
  private async running(where: { storeId?: string; marketId?: string }) {
    const now = new Date();
    const rows = await this.prisma.promotion.findMany({
      where: {
        ...where,
        fundedBy: 'MERCHANT',
        status: 'ACTIVE',
        firstOrderOnly: false,
        startsAt: { lte: now },
        endsAt: { gt: now },
      },
      orderBy: { id: 'desc' },
      select: {
        id: true,
        storeId: true,
        name: true,
        nameAr: true,
        budgetMinor: true,
        reservedMinor: true,
        spentMinor: true,
      },
    });
    return rows.filter(
      (r) => r.budgetMinor === null || r.reservedMinor + r.spentMinor < r.budgetMinor,
    );
  }
}

const toPublicOffer = (r: PublicOffer): PublicOffer => ({
  id: r.id,
  name: r.name,
  nameAr: r.nameAr,
});
