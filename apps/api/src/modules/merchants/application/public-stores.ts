import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { Paged, unknownCursor } from '../../../platform/http/paging.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import { containsEveryWord, withStatementTimeout } from '../../../platform/database/search.js';
import { escapeLike, type SearchTerms } from '../../../common/search/search-terms.js';
import { Prisma } from '../../../generated/prisma/client.js';
import { PolicyResolver } from '../../configuration/configuration.public.js';
import { type MarketAtPoint, ServiceAreaQueries } from '../../geo/geo.public.js';
import { type ArrivalRange, arrivalRange } from '../domain/arrival-range.js';
import { effectiveMinimumOrder, type NextOpening } from '../domain/merchant-rules.js';
import { distanceMeters } from '../domain/store-coverage.js';
import {
  compareFeedKeys,
  decodeFeedCursor,
  encodeFeedCursor,
  type FeedKey,
  feedInstant,
} from '../domain/store-feed.js';
import {
  compareSearchKeys,
  decodeSearchCursor,
  encodeSearchCursor,
  type MatchRank,
  type SearchKey,
} from '../domain/store-search.js';
import { coarsePoint, type StoreTypeSummary } from '../domain/store-types.js';
import { StoreCourierRegistry } from './store-courier-port.js';
import { StoreCoverageService } from './store-coverage.service.js';
import { StoreDeliveryFeeRegistry } from './store-delivery-fee-port.js';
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
  /** To the asked point, by the rules of a quote; null where none is set. Absent without one. */
  deliveryFeeMinor?: string | null;
  /** About when an order from there arrives at the asked point (D-175). Absent without one. */
  arrival?: ArrivalRange | null;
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

export interface SearchFilter extends Omit<NearFilter, 'q'> {
  terms: SearchTerms;
  limit?: number | undefined;
  cursor?: string | undefined;
}

/**
 * Of these branches, the ones selling a product that matches (the catalog's rule), and whether
 * by a product's name or only with its description.
 */
export type ProductStoreMatcher = (
  db: TransactionClient,
  storeIds: string[],
) => Promise<ReadonlyMap<string, { byName: boolean }>>;

/** The most search results one page holds, and what a request without `limit` gets. */
export const SEARCH_PAGE_MAX = 20;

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
    private readonly fees: StoreDeliveryFeeRegistry,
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
    return this.cards(market.marketId, serving, [...serving.keys()], point);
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
      .map((f) => ({
        key: { id: f.id, open: f.open, meters: metersTo(f, point) } satisfies FeedKey,
        opensNext: f.opensNext,
      }))
      .sort((a, b) => compareFeedKeys(a.key, b.key));
    const rest = cursor ? matching.filter((m) => compareFeedKeys(m.key, cursor) > 0) : matching;
    const limit = filter.limit ?? STORE_PAGE_MAX;
    const chosen = rest.slice(0, limit);
    return new Paged(
      await this.feedCards(market.marketId, serving, chosen, point),
      rest.length > limit ? encodeFeedCursor({ ...chosen.at(-1)!.key, at }) : null,
    );
  }

  /**
   * The branches of `storeIds` that the list shows at the point (T-MOBILE-011), in the order of
   * {@link page}: the same visibility, type, market and coverage rules; closed ones stay.
   */
  async among(
    point: { lat: number; lng: number },
    storeIds: readonly string[],
    marketId?: string,
  ): Promise<FeedStoreView[]> {
    const market = await this.marketAt(point, marketId);
    if (!market || storeIds.length === 0) return [];
    const serving = await this.serving(market, point, { ids: storeIds });
    const chosen = (await this.stores.openFacts([...serving.keys()], new Date()))
      .map((f) => ({
        key: { id: f.id, open: f.open, meters: metersTo(f, point) } satisfies FeedKey,
        opensNext: f.opensNext,
      }))
      .sort((a, b) => compareFeedKeys(a.key, b.key));
    return this.feedCards(market.marketId, serving, chosen, point);
  }

  /**
   * T-CATALOG-006: the branches {@link near} would show at the point whose name matches, or that
   * sell a matching product. Nothing outside that set is ever looked at. Open first, then the
   * quality of the match, then nearest (as {@link page} measures it), then id.
   */
  async search(
    point: { lat: number; lng: number },
    filter: SearchFilter,
    sellsMatch: ProductStoreMatcher,
  ): Promise<Paged<FeedStoreView>> {
    const cursor = filter.cursor === undefined ? null : decodeSearchCursor(filter.cursor);
    if (filter.cursor !== undefined && !cursor) throw unknownCursor();
    const market = await this.marketAt(point, filter.marketId);
    if (!market) return new Paged<FeedStoreView>([], null);
    const serving = await this.serving(market, point, { kind: filter.kind });
    if (serving.size === 0) return new Paged<FeedStoreView>([], null);
    const ids = [...serving.keys()];
    const ranks = await withStatementTimeout(this.prisma, async (db) => {
      const named = await this.nameRanks(db, ids, filter.terms);
      for (const [id, { byName }] of await sellsMatch(db, ids)) {
        if (!named.has(id)) named.set(id, byName ? 2 : 3);
      }
      return named;
    });
    const at = feedInstant(cursor, new Date());
    const matching = (await this.stores.openFacts([...ranks.keys()], at))
      .map((f) => ({
        key: {
          id: f.id,
          open: f.open,
          rank: ranks.get(f.id)!,
          meters: metersTo(f, point),
        } satisfies SearchKey,
        opensNext: f.opensNext,
      }))
      .sort((a, b) => compareSearchKeys(a.key, b.key));
    const rest = cursor ? matching.filter((m) => compareSearchKeys(m.key, cursor) > 0) : matching;
    const limit = filter.limit ?? SEARCH_PAGE_MAX;
    const chosen = rest.slice(0, limit);
    return new Paged(
      await this.feedCards(market.marketId, serving, chosen, point),
      rest.length > limit ? encodeSearchCursor({ ...chosen.at(-1)!.key, at }) : null,
    );
  }

  /** Branches of `ids` whose own name holds every word; 0 where a name starts with the text. */
  private async nameRanks(
    db: TransactionClient,
    ids: string[],
    terms: SearchTerms,
  ): Promise<Map<string, MatchRank>> {
    const prefix = `${escapeLike(terms.text)}%`;
    const rows = await db.$queryRaw<{ id: string; starts: boolean }[]>`
      SELECT id, (search_normalize(name) LIKE ${prefix}
                  OR search_normalize(COALESCE(name_ar, '')) LIKE ${prefix}) AS starts
        FROM stores
       WHERE id = ANY(${ids}::uuid[])
         AND ${containsEveryWord(Prisma.sql`search_text`, terms.words)}`;
    return new Map(rows.map((r) => [r.id, r.starts ? 0 : 1]));
  }

  private async feedCards(
    marketId: string,
    serving: Map<string, string>,
    chosen: { key: FeedKey; opensNext: () => NextOpening | null }[],
    point: { lat: number; lng: number },
  ): Promise<FeedStoreView[]> {
    const cards = await this.cards(
      marketId,
      serving,
      chosen.map((c) => c.key.id),
      point,
    );
    const next = new Map(chosen.map((c) => [c.key.id, c.opensNext]));
    return cards.map((card) => ({
      ...card,
      opensNext: card.openNow.open ? null : next.get(card.id)!(),
    }));
  }

  /** Cards of these serving branches, in this order, with minimum order, rating and fee. */
  private async cards(
    marketId: string,
    serving: Map<string, string>,
    ids: string[],
    point: { lat: number; lng: number },
  ): Promise<ListedStoreView[]> {
    const views = await this.stores.views(ids);
    const listed = await this.withMinimum(
      marketId,
      views.map((v) => ({ view: toPublic(v), cityId: v.cityId, areaId: serving.get(v.id)! })),
    );
    const fees = await this.fees.get().deliveryFees(
      marketId,
      views.map((v) => ({
        storeId: v.id,
        merchantId: v.merchantId,
        cityId: v.cityId,
        storeKind: v.kind,
        location: v.location,
        serviceAreaId: serving.get(v.id)!,
      })),
    );
    const arrivals = await this.arrivals(
      marketId,
      views.map((v, i) => ({ view: listed[i]!, cityId: v.cityId })),
      point,
    );
    return (await this.rated(marketId, listed)).map((card, i) => ({
      ...card,
      deliveryFeeMinor: fees.get(card.id)?.toString() ?? null,
      arrival: arrivals[i]!,
    }));
  }

  /** The arrival range of each branch at the point, in one policy lookup. */
  private async arrivals(
    marketId: string,
    branches: { view: PublicStoreView; cityId: string }[],
    point: { lat: number; lng: number },
  ): Promise<(ArrivalRange | null)[]> {
    const policies = await this.policies.resolveMany(
      'order.arrival',
      branches.map((b) => ({ marketId, cityId: b.cityId })),
    );
    return branches.map(({ view }, i) =>
      arrivalRange(
        policies[i]!.value!,
        view.prepTimeMinutes,
        distanceMeters(view.location, point).meters,
      ),
    );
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

  /**
   * Of these branches and store types, the ones {@link near} would show at the point (the same
   * visibility, delivery and coverage rules). For what points at a store or a type, as a banner.
   */
  async availableAmong(
    market: MarketAtPoint,
    point: { lat: number; lng: number },
    wanted: { storeIds: string[]; kinds: string[] },
  ): Promise<{ storeIds: ReadonlySet<string>; kinds: ReadonlySet<string> }> {
    if (wanted.storeIds.length === 0 && wanted.kinds.length === 0) {
      return { storeIds: new Set(), kinds: new Set() };
    }
    const serving = await this.serving(market, point, { only: wanted });
    const kinds = await this.prisma.store.findMany({
      where: { id: { in: [...serving.keys()] } },
      select: { kind: true },
      distinct: ['kind'],
    });
    return { storeIds: new Set(serving.keys()), kinds: new Set(kinds.map((k) => k.kind)) };
  }

  /** The one market a customer at this point sees, or null when none delivers there. */
  async marketAt(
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
    filter: {
      kind?: string;
      q?: string;
      ids?: readonly string[];
      only?: { storeIds: string[]; kinds: string[] };
    },
    take?: number,
  ): Promise<Map<string, string>> {
    const q = filter.q?.trim();
    const rows = await this.prisma.store.findMany({
      where: {
        cityId: { in: market.cityIds },
        status: 'ACTIVE',
        merchant: { status: 'ACTIVE', marketId: market.marketId },
        storeType: offeredIn(market.marketId),
        ...(filter.only
          ? {
              AND: {
                OR: [{ id: { in: filter.only.storeIds } }, { kind: { in: filter.only.kinds } }],
              },
            }
          : {}),
        ...(filter.kind ? { kind: filter.kind } : {}),
        ...(filter.ids ? { id: { in: [...filter.ids] } } : {}),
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
   * carries the platform's city or market floor, not a delivery zone's. With a `point` it also
   * says about when an order arrives there; whether the branch delivers there is the quote's word.
   */
  async detail(storeId: string, point?: { lat: number; lng: number }): Promise<ListedStoreView> {
    const view = await this.get(storeId);
    const { merchant, cityId } = await this.prisma.store.findUniqueOrThrow({
      where: { id: storeId },
      select: { cityId: true, merchant: { select: { marketId: true } } },
    });
    const [listed] = await this.withMinimum(merchant.marketId, [{ view, cityId }]);
    const [rated] = await this.rated(merchant.marketId, [listed!]);
    if (!point) return rated!;
    const [arrival] = await this.arrivals(merchant.marketId, [{ view, cityId }], point);
    return { ...rated!, arrival: arrival! };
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

/** Whole metres to the point the customer may know, so order tells nothing about a hidden one. */
function metersTo(
  branch: { location: { lat: number; lng: number }; hidesAddress: boolean },
  point: { lat: number; lng: number },
): number {
  const shown = branch.hidesAddress ? coarsePoint(branch.location) : branch.location;
  return Math.round(distanceMeters(shown, point).meters);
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
