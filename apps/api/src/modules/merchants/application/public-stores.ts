import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { Paged, unknownCursor } from '../../../platform/http/paging.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { type MarketAtPoint, ServiceAreaQueries } from '../../geo/geo.public.js';
import { effectiveMinimumOrder, type NextOpening } from '../domain/merchant-rules.js';
import { distanceMeters } from '../domain/store-coverage.js';
import {
  compareFeedKeys,
  decodeFeedCursor,
  encodeFeedCursor,
  type FeedKey,
  feedInstant,
} from '../domain/store-feed.js';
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

/** A card of the filtered, paged list (T-MOBILE-010). */
export interface FeedStoreView extends ListedStoreView {
  /** Only while closed and opening within a week. */
  opensNext: NextOpening | null;
}

export interface NearFilter {
  kind?: string | undefined;
  q?: string | undefined;
  marketId?: string | undefined;
}

export interface PageFilter extends NearFilter {
  openNow?: boolean | undefined;
  minRating?: number | undefined;
  limit?: number | undefined;
  cursor?: string | undefined;
}

/** The most branches one page holds, and what a filtered request without `limit` gets. */
export const STORE_PAGE_MAX = 50;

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
    filter: NearFilter = {},
  ): Promise<ListedStoreView[]> {
    const market = await this.marketAt(point, filter.marketId);
    if (!market) return [];
    const serving = await this.serving(market, point, filter, 100);
    return this.cards(market.marketId, serving, [...serving.keys()]);
  }

  /**
   * The same branches as {@link near}, filtered and paged: open first, then nearest, then id.
   * Filters apply after the visibility and coverage rules, so they never add a branch. The
   * distance is measured to the point the customer may know, so the order does not reveal more
   * about a hidden address than its rounded point. A fixed number of queries at any size.
   */
  async page(
    point: { lat: number; lng: number },
    filter: PageFilter = {},
  ): Promise<Paged<FeedStoreView>> {
    const cursor = filter.cursor === undefined ? null : decodeFeedCursor(filter.cursor);
    if (filter.cursor !== undefined && !cursor) throw unknownCursor();
    const market = await this.marketAt(point, filter.marketId);
    if (!market) return new Paged<FeedStoreView>([], null);
    const serving = await this.serving(market, point, filter);
    const at = feedInstant(cursor, new Date());
    const facts = await this.stores.openFacts([...serving.keys()], at);
    const ratings =
      filter.minRating === undefined
        ? null
        : await this.ratings.get().publicRatings([...serving.keys()], market.marketId);
    const matching = facts
      .filter((f) => !filter.openNow || f.open)
      .filter(
        (f) => ratings === null || Number(ratings.get(f.id)?.average ?? 0) >= filter.minRating!,
      )
      .map((f) => {
        const shown = f.hidesAddress ? coarsePoint(f.location) : f.location;
        const key: FeedKey = {
          id: f.id,
          open: f.open,
          meters: Math.round(distanceMeters(shown, point).meters),
        };
        return { key, opensNext: f.opensNext };
      })
      .sort((a, b) => compareFeedKeys(a.key, b.key));
    const rest = cursor ? matching.filter((m) => compareFeedKeys(m.key, cursor) > 0) : matching;
    const limit = filter.limit ?? STORE_PAGE_MAX;
    const chosen = rest.slice(0, limit);
    const cards = await this.cards(
      market.marketId,
      serving,
      chosen.map((c) => c.key.id),
    );
    const next = new Map(chosen.map((c) => [c.key.id, c.opensNext]));
    return new Paged(
      cards.map((card) => ({
        ...card,
        opensNext: card.openNow.open ? null : next.get(card.id)!(),
      })),
      rest.length > limit ? encodeFeedCursor({ ...chosen.at(-1)!.key, at }) : null,
    );
  }

  /** Cards of these serving branches, in this order, with minimum order and rating. */
  private async cards(
    marketId: string,
    serving: Map<string, string>,
    ids: string[],
  ): Promise<ListedStoreView[]> {
    const views = await this.stores.views(ids);
    const listed = await this.withMinimum(
      marketId,
      views.map((v) => ({ view: toPublic(v), cityId: v.cityId, areaId: serving.get(v.id)! })),
    );
    return this.rated(marketId, listed);
  }

  /**
   * The store types a customer can choose at a point: offered in the market there, with at least
   * one branch `near` would show. Same market resolution as `near`.
   */
  async typesNear(
    point: { lat: number; lng: number },
    marketId?: string,
  ): Promise<(StoreTypeSummary & { branchCount: number })[]> {
    const market = await this.marketAt(point, marketId);
    if (!market) return [];
    const serving = await this.serving(market, point, {});
    const counts = await this.prisma.store.groupBy({
      by: ['kind'],
      where: { id: { in: [...serving.keys()] } },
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

  /** The visible branches that deliver to the point (name order), each with the area it uses. */
  private async serving(
    market: MarketAtPoint,
    point: { lat: number; lng: number },
    filter: { kind?: string; q?: string },
    take?: number,
  ): Promise<Map<string, string>> {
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
      take,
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
    return new Map(
      deliverable.flatMap((r) => {
        const area = areas.get(r.id);
        return area ? [[r.id, area] as const] : [];
      }),
    );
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
