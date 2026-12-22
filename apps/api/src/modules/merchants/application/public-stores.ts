import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { ServiceAreaQueries } from '../../geo/geo.public.js';
import { StoreCoverageService } from './store-coverage.service.js';
import { StoreRatingRegistry, type StoreRatingView } from './store-rating-port.js';
import { StoreService, type StoreView } from './store.service.js';

/** What customers may see of a branch (no internal settings such as modes or stock policy). */
export interface PublicStoreView {
  id: string;
  name: string;
  nameAr: string | null;
  kind: 'RESTAURANT' | 'GROCERY';
  addressText: string;
  location: { lat: number; lng: number };
  timezone: string;
  currency: { code: string; exponent: number };
  prepTimeMinutes: number;
  minimumOrderMinor: string | null;
  hours: { dayOfWeek: number; opens: string; closes: string }[];
  openNow: { open: boolean; reason: string };
}

/** A store card or page: with its public rating, null while there is none to show. */
export interface ListedStoreView extends PublicStoreView {
  rating: StoreRatingView | null;
}

export const storeNotVisible = () =>
  new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'This store is not available.');

/**
 * Public browse (T-CATALOG-004). Visible branches: merchant ACTIVE, branch ACTIVE and market
 * ACTIVE (a paused, closed or suspended branch is hidden). Coverage (DC-003): the point resolves
 * to the active markets whose active areas cover it; a customer sees only the branches of ONE
 * market, in that market's covering cities. When markets overlap at the point, the caller must
 * name the market (`marketId`, from GET /coverage) — never guessed, never mixed.
 */
@Injectable()
export class PublicStores {
  constructor(
    private readonly prisma: PrismaService,
    private readonly ratings: StoreRatingRegistry,
    private readonly stores: StoreService,
    private readonly areas: ServiceAreaQueries,
    private readonly coverage: StoreCoverageService,
  ) {}

  async near(
    point: { lat: number; lng: number },
    filter: { kind?: 'RESTAURANT' | 'GROCERY'; q?: string; marketId?: string } = {},
  ): Promise<ListedStoreView[]> {
    const markets = await this.areas.marketsAt(point);
    if (markets.length === 0) return [];
    let market = markets[0]!;
    if (filter.marketId) {
      const chosen = markets.find((m) => m.marketId === filter.marketId);
      if (!chosen) return []; // that market does not deliver here
      market = chosen;
    } else if (markets.length > 1) {
      throw new DomainError(
        'CONFLICT',
        'MARKET_AMBIGUOUS',
        'Several service regions deliver here. Choose one.',
        markets.map((m) => ({ field: 'marketId', issue: `${m.marketId} ${m.marketName}` })),
      );
    }
    const q = filter.q?.trim();
    const rows = await this.prisma.store.findMany({
      where: {
        cityId: { in: market.cityIds },
        status: 'ACTIVE',
        // Only branches that can deliver here: merchant-courier modes refuse every quote until
        // merchant couriers exist (T-DELIVERY-011, which lifts this filter).
        deliveryMode: 'PLATFORM_ONLY',
        merchant: { status: 'ACTIVE', marketId: market.marketId },
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(q
          ? {
              OR: [
                { name: { contains: q, mode: 'insensitive' as const } },
                { nameAr: { contains: q, mode: 'insensitive' as const } },
              ],
            }
          : {}),
      },
      select: { id: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: 100,
    });
    // Branch coverage (T-GEO-008): only branches whose own delivery areas include the point.
    const serving = await this.coverage.servingStores(
      rows.map((r) => r.id),
      point,
    );
    const views = await Promise.all(
      rows.filter((r) => serving.has(r.id)).map((r) => this.stores.view(r.id)),
    );
    return this.rated(market.marketId, views.map(toPublic));
  }

  /** The public store page: the branch with its rating. */
  async detail(storeId: string): Promise<ListedStoreView> {
    const view = await this.get(storeId);
    const { merchant } = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { merchant: { select: { marketId: true } } },
    });
    const [rated] = await this.rated(merchant.marketId, [view]);
    return rated!;
  }

  /** One lookup for the whole list. */
  private async rated(marketId: string, views: PublicStoreView[]): Promise<ListedStoreView[]> {
    const ratings = await this.ratings.get().publicRatings(
      views.map((v) => v.id),
      marketId,
    );
    return views.map((v) => ({ ...v, rating: ratings.get(v.id) ?? null }));
  }

  async get(storeId: string): Promise<PublicStoreView> {
    const visible = await this.prisma.store.findFirst({
      where: {
        id: storeId,
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE', market: { status: 'ACTIVE' } },
      },
      select: { id: true },
    });
    if (!visible) throw storeNotVisible();
    return toPublic(await this.stores.view(storeId));
  }

  async isVisible(storeId: string): Promise<boolean> {
    const n = await this.prisma.store.count({
      where: {
        id: storeId,
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE', market: { status: 'ACTIVE' } },
      },
    });
    return n === 1;
  }
}

function toPublic(s: StoreView): PublicStoreView {
  return {
    id: s.id,
    name: s.name,
    nameAr: s.nameAr,
    kind: s.kind,
    addressText: s.addressText,
    location: s.location,
    timezone: s.timezone,
    currency: s.currency,
    prepTimeMinutes: s.prepTimeMinutes,
    minimumOrderMinor: s.minimumOrderMinor,
    hours: s.hours,
    openNow: s.openNow,
  };
}
