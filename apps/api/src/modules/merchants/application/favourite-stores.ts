import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { type FeedStoreView, PublicStores, storeNotVisible } from './public-stores.js';

export const MAX_FAVOURITE_STORES = 100;

export interface FavouriteStoreView {
  store: FeedStoreView;
  /** Whether it delivers to the asked point; null when none was given. */
  delivers: boolean | null;
}

/**
 * The stores a customer keeps (T-MOBILE-011). Adding and removing are idempotent. A branch that
 * is paused, closed or suspended is left out of the list and comes back when it is visible again.
 */
@Injectable()
export class FavouriteStores {
  constructor(
    private readonly prisma: PrismaService,
    private readonly stores: PublicStores,
  ) {}

  /** Newest first. */
  async list(
    userId: string,
    at?: { point: { lat: number; lng: number }; marketId?: string | undefined },
  ): Promise<FavouriteStoreView[]> {
    const rows = await this.prisma.favouriteStore.findMany({
      where: { userId },
      orderBy: [{ createdAt: 'desc' }, { storeId: 'desc' }],
      select: { storeId: true },
    });
    return this.stores.chosen(
      rows.map((r) => r.storeId),
      at,
    );
  }

  async add(userId: string, storeId: string): Promise<void> {
    if (!(await this.stores.isVisible(storeId))) throw storeNotVisible();
    const others = await this.prisma.favouriteStore.count({
      where: { userId, storeId: { not: storeId } },
    });
    // Requests at the same time may pass this by a few; the limit only bounds the list's size.
    if (others >= MAX_FAVOURITE_STORES) {
      throw new DomainError(
        'RULE_VIOLATION',
        'FAVOURITES_FULL',
        'There are too many favourite stores. Remove one first.',
        [{ issue: `at most ${MAX_FAVOURITE_STORES}` }],
      );
    }
    await this.prisma.favouriteStore.createMany({
      data: [{ userId, storeId }],
      skipDuplicates: true,
    });
  }

  async remove(userId: string, storeId: string): Promise<void> {
    await this.prisma.favouriteStore.deleteMany({ where: { userId, storeId } });
  }
}
