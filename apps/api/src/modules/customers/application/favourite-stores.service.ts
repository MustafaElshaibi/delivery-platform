import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import {
  type FeedStoreView,
  PublicStores,
  storeNotVisible,
} from '../../merchants/merchants.public.js';

/** A technical bound on one customer's list (open question in docs/open-decisions.md). */
export const MAX_FAVOURITE_STORES = 100;

/**
 * A customer's favourite stores (T-MOBILE-011, D-070). Every method takes the signed-in customer,
 * so nobody reads or changes another's. What a favourite shows follows the store list: a store
 * that is hidden or does not deliver to the point is left out, and comes back when it does.
 */
@Injectable()
export class FavouriteStores {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
  ) {}

  /** Every store id the customer marked, newest first (to show the mark on a store). */
  async ids(customerId: string): Promise<string[]> {
    const rows = await this.prisma.favouriteStore.findMany({
      where: { customerId },
      orderBy: [{ createdAt: 'desc' }, { storeId: 'asc' }],
      select: { storeId: true },
    });
    return rows.map((r) => r.storeId);
  }

  async list(
    customerId: string,
    point: { lat: number; lng: number },
    marketId?: string,
  ): Promise<FeedStoreView[]> {
    return this.stores.among(point, await this.ids(customerId), marketId);
  }

  /** Adding what is already there does nothing, even if the store is hidden by now. */
  async add(customerId: string, storeId: string): Promise<void> {
    const key = { customerId_storeId: { customerId, storeId } };
    if (await this.prisma.favouriteStore.findUnique({ where: key })) return;
    if (!(await this.stores.isVisible(storeId))) throw storeNotVisible();
    await this.prisma.$transaction(async (tx) => {
      // Serialises one customer's adds, so the bound holds under concurrent requests.
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${`favourites:${customerId}`}))`;
      if (await tx.favouriteStore.findUnique({ where: key })) return;
      if ((await tx.favouriteStore.count({ where: { customerId } })) >= MAX_FAVOURITE_STORES) {
        throw new DomainError(
          'RULE_VIOLATION',
          'FAVOURITES_FULL',
          'You have too many favourite stores. Remove one to add another.',
          [{ issue: `at most ${MAX_FAVOURITE_STORES}` }],
        );
      }
      await tx.favouriteStore.create({ data: { customerId, storeId } });
    });
  }

  async remove(customerId: string, storeId: string): Promise<void> {
    await this.prisma.favouriteStore.deleteMany({ where: { customerId, storeId } });
  }
}
