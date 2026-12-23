import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { type MarketAtPoint, ServiceAreaQueries } from '../../geo/geo.public.js';
import { effectiveMinimumOrder } from '../domain/merchant-rules.js';
import { coarsePoint, type StoreTypeSummary } from '../domain/store-types.js';
import { StoreCourierRegistry } from './store-courier-port.js';
import { StoreCoverageService } from './store-coverage.service.js';
import { StoreRatingRegistry, type StoreRatingView } from './store-rating-port.js';
import { StoreService, type StoreView } from './store.service.js';
import { offeredIn, StoreTypeQueries } from './store-types.queries.js';

/** What customers may see of a branch (no internal settings such as modes or stock policy). */
export interface PublicStoreView {
  id: string;
  name: string;
  nameAr: string | null;
  kind: string;
  type: StoreTypeSummary & { asksMissingItems: boolean };
  /** Empty, with a rounded location, when the type hides the address. */
  addressText: string;
  location: { lat: number; lng: number };
  timezone: string;
  currency: { code: string; exponent: number };
  prepTimeMinutes: number;
  /** What a quote would require: the branch's minimum under the platform's floor. */
  minimumOrderMinor: string | null;
  hours: { dayOfWeek: number; opens: string; closes: string }[];
  openNow: { open: boolean; reason: string };
  logoUrl: string | null;
  coverUrl: string | null;
}

/** A store card or page: with its public rating, null while there is none to show. */
export interface ListedStoreView extends PublicStoreView {
  rating: StoreRatingView | null;
}

/** Branches of one market that deliver to a point, each with its serving area. */
export interface ServingStores {
  marketId: string;
  areas: ReadonlyMap<string, string>;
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
    private readonly storeCouriers: StoreCourierRegistry,
    private readonly policies: PolicyResolver,
    private readonly types: StoreTypeQueries,
  ) {}

  async near(
    point: { lat: number; lng: number },
    filter: { kind?: string; q?: string; marketId?: string } = {},
  ): Promise<ListedStoreView[]> {
    const serving = await this.serving(point, filter, 100);
    return serving ? this.list(serving, [...serving.areas.keys()]) : [];
  }

  /**
   * The store types a customer can choose at a point: offered in the market there, with at least
   * one branch `near` would show. Same market resolution as `near`.
   */
  async typesNear(
    point: { lat: number; lng: number },
    marketId?: string,
  ): Promise<(StoreTypeSummary & { branchCount: number })[]> {
    const serving = await this.serving(point, { marketId });
    if (!serving) return [];
    const counts = await this.prisma.store.groupBy({
      by: ['kind'],
      where: { id: { in: [...serving.areas.keys()] } },
      _count: { _all: true },
    });
    const rows = await this.prisma.storeType.findMany({
      where: { code: { in: counts.map((c) => c.kind) } },
      orderBy: [{ sortOrder: 'asc' }, { code: 'asc' }],
      select: { code: true, name: true, nameAr: true, icon: true },
    });
    return rows.map((type) => ({
      ...type,
      branchCount: counts.find((c) => c.kind === type.code)!._count._all,
    }));
  }

  /** The one market a customer at this point sees, or null when none delivers there. */
  private async marketAt(
    point: { lat: number; lng: number },
    marketId?: string,
  ): Promise<MarketAtPoint | null> {
    const markets = await this.areas.marketsAt(point);
    if (markets.length === 0) return null;
    if (marketId) return markets.find((m) => m.marketId === marketId) ?? null;
    if (markets.length > 1) {
      throw new DomainError(
        'CONFLICT',
        'MARKET_AMBIGUOUS',
        'Several service regions deliver here. Choose one.',
        markets.map((m) => ({ field: 'marketId', issue: `${m.marketId} ${m.marketName}` })),
      );
    }
    return markets[0]!;
  }

  /**
   * The visible branches that can deliver to the point, by name, with the area that serves each;
   * null where no market (or not the named one) delivers. `list` turns some of them into cards.
   */
  async serving(
    point: { lat: number; lng: number },
    filter: { kind?: string; q?: string; marketId?: string } = {},
    limit?: number,
  ): Promise<ServingStores | null> {
    const market = await this.marketAt(point, filter.marketId);
    if (!market) return null;
    const q = filter.q?.trim();
    const rows = await this.prisma.store.findMany({
      where: {
        cityId: { in: market.cityIds },
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE', marketId: market.marketId },
        storeType: offeredIn(market.marketId),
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
      select: { id: true, merchantId: true, deliveryMode: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
      take: limit,
    });
    // Only branches that can deliver: one that only uses its own couriers needs an approved one
    // (the same condition the quote applies). One query for the whole list.
    const storeOnly = rows.filter((r) => r.deliveryMode === 'STORE_ONLY');
    const served = storeOnly.length
      ? await this.storeCouriers
          .get()
          .served(storeOnly.map((r) => ({ merchantId: r.merchantId, storeId: r.id })))
      : new Set<string>();
    const deliverable = rows.filter((r) => r.deliveryMode !== 'STORE_ONLY' || served.has(r.id));
    // Branch coverage (T-GEO-008): only branches whose own delivery areas include the point.
    const areas = await this.coverage.servingStores(
      deliverable.map((r) => r.id),
      point,
    );
    return {
      marketId: market.marketId,
      areas: new Map(
        deliverable.flatMap((r) => (areas.has(r.id) ? [[r.id, areas.get(r.id)!]] : [])),
      ),
    };
  }

  /** Store cards for some of the serving branches, in the order given. */
  async list(serving: ServingStores, storeIds: readonly string[]): Promise<ListedStoreView[]> {
    const views = await Promise.all(storeIds.map((id) => this.stores.view(id)));
    const listed = await this.withMinimum(
      serving.marketId,
      views.map((v) => ({
        view: toPublic(v),
        cityId: v.cityId,
        areaId: serving.areas.get(v.id),
      })),
    );
    return this.rated(serving.marketId, listed);
  }

  /**
   * The public store page: the branch with its rating. It has no delivery point, so its minimum
   * carries the platform's city or market floor, not a delivery zone's.
   */
  async detail(storeId: string): Promise<ListedStoreView> {
    const view = await this.get(storeId);
    const { merchant, cityId } = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { cityId: true, merchant: { select: { marketId: true } } },
    });
    const [listed] = await this.withMinimum(merchant.marketId, [{ view, cityId }]);
    const [rated] = await this.rated(merchant.marketId, [listed!]);
    return rated!;
  }

  /** Replaces each branch's own minimum with the effective one, in one policy lookup. */
  private async withMinimum(
    marketId: string,
    branches: { view: PublicStoreView; cityId: string; areaId?: string }[],
  ): Promise<PublicStoreView[]> {
    const floors = await this.policies.resolveMany(
      'order.minimum',
      branches.map((b) => ({ marketId, cityId: b.cityId, serviceAreaId: b.areaId })),
    );
    return branches.map(({ view }, i) => {
      const branch = view.minimumOrderMinor === null ? null : BigInt(view.minimumOrderMinor);
      const minimum = effectiveMinimumOrder(branch, floors[i]!.value);
      return { ...view, minimumOrderMinor: minimum?.toString() ?? null };
    });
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
    if (!(await this.isVisible(storeId))) throw storeNotVisible();
    return toPublic(await this.stores.view(storeId));
  }

  async isVisible(storeId: string): Promise<boolean> {
    const store = await this.prisma.store.findFirst({
      where: {
        id: storeId,
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE', market: { status: 'ACTIVE' } },
      },
      select: { kind: true, merchant: { select: { marketId: true } } },
    });
    if (!store) return false;
    return (await this.types.offered(store.kind, store.merchant.marketId)) !== null;
  }
}

function toPublic(s: StoreView): PublicStoreView {
  const { hidesAddress, ...type } = s.type;
  return {
    id: s.id,
    name: s.name,
    nameAr: s.nameAr,
    kind: s.kind,
    type,
    addressText: hidesAddress ? '' : s.addressText,
    location: hidesAddress ? coarsePoint(s.location) : s.location,
    timezone: s.timezone,
    currency: s.currency,
    prepTimeMinutes: s.prepTimeMinutes,
    minimumOrderMinor: s.minimumOrderMinor,
    hours: s.hours,
    openNow: s.openNow,
    logoUrl: s.logoUrl,
    coverUrl: s.coverUrl,
  };
}
