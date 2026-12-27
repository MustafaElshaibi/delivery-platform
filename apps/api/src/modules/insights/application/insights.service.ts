import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import {
  type CalendarPeriod,
  calendarPeriod,
  calendarToday,
} from '../../../platform/database/calendar-period.js';
import { PrismaService } from '../../../platform/database/prisma.service.js';
import { DeliveryFigures, type DeliveryTotals } from '../../delivery/delivery.public.js';
import { CityQueries, type MarketInfo, MarketQueries } from '../../geo/geo.public.js';
import { AccountDirectory, Permission, type Principal } from '../../identity/identity.public.js';
import { MerchantQueries } from '../../merchants/merchants.public.js';
import { type DurationFigures, MarketSales } from '../../ordering/ordering.public.js';
import { CourierRatings } from '../../reviews/reviews.public.js';

/** A quarter: beside the quarter before it, half a year of orders is read. */
export const MAX_DAYS = 92;

export interface InsightsFilter {
  marketId: string;
  /** The last so many days, today included. */
  days?: number;
  /** Without `days`: calendar days `YYYY-MM-DD`, both included. */
  from?: string;
  to?: string;
  cityId?: string;
  storeId?: string;
}

interface Selection {
  market: MarketInfo;
  period: CalendarPeriod;
  scope: { marketId: string; storeIds?: string[] };
}

/**
 * Business figures of a market for staff (T-WEB-020). Owns no table: each module counts its own,
 * and this one settles which market, branches and days are meant. A figure here and on the
 * merchant's own sales page comes from the same query.
 */
@Injectable()
export class InsightsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly markets: MarketQueries,
    private readonly cities: CityQueries,
    private readonly merchants: MerchantQueries,
    private readonly sales: MarketSales,
    private readonly deliveries: DeliveryFigures,
    private readonly accounts: AccountDirectory,
    private readonly ratings: CourierRatings,
  ) {}

  async salesOf(filter: InsightsFilter) {
    const selection = await this.select(filter);
    const { market, scope, period } = selection;
    const figures = await this.sales.figures(scope, period);
    const names = await this.merchants.storeSummaries([
      ...new Set(
        [...figures.bestStores, ...figures.lostStores, ...figures.products].map((r) => r.storeId),
      ),
    ]);
    const named = <T extends { storeId: string }>(row: T) => ({
      ...row,
      storeName: names.get(row.storeId)?.name ?? '',
      storeNameAr: names.get(row.storeId)?.nameAr ?? null,
    });
    return {
      ...this.head(selection),
      currency: { code: market.currencyCode, exponent: market.currencyExponent },
      ...figures,
      products: figures.products.map(named),
      bestStores: figures.bestStores.map(named),
      lostStores: figures.lostStores.map(named),
    };
  }

  /** Courier ratings only for a caller who may read reviews, where they come from. */
  async deliveryOf(principal: Principal, filter: InsightsFilter) {
    const selection = await this.select(filter);
    const { scope, period: p } = selection;
    // One after another: a page of figures must not take every connection.
    const current = await this.deliveries.totals(scope, p.start, p.end);
    const previous = await this.deliveries.totals(scope, p.previousStart, p.previousEnd);
    const door = await this.sales.doorToDoor(scope, p.start, p.end);
    const doorBefore = await this.sales.doorToDoor(scope, p.previousStart, p.previousEnd);
    const { total, items } = await this.deliveries.couriers(scope, p.start, p.end);
    const ids = items.map((c) => c.courierId);
    const names = await this.accounts.summaries(ids);
    const permissions: ReadonlySet<string> = principal.permissions;
    const ratings = permissions.has(Permission.REVIEWS_READ)
      ? await this.ratings.ofPeriod(ids, p.start, p.end, scope.storeIds)
      : null;
    return {
      ...this.head(selection),
      current: deliveryView(current, door),
      previous: deliveryView(previous, doorBefore),
      courierCount: total,
      couriers: items.map((c) => ({
        ...c,
        displayName: names.get(c.courierId)?.displayName ?? '',
        ...(ratings ? { rating: ratings.get(c.courierId) ?? null } : {}),
      })),
    };
  }

  private head({ market, period }: Selection) {
    return {
      marketId: market.id,
      from: period.from,
      to: period.to,
      days: period.days,
      timezone: period.timezone,
    };
  }

  private async select(f: InsightsFilter): Promise<Selection> {
    const market = await this.markets.get(f.marketId);
    if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
    const store = f.storeId ? await this.merchants.storeContext(f.storeId) : null;
    if (f.storeId && (store?.marketId !== market.id || (f.cityId && store.cityId !== f.cityId))) {
      throw new DomainError('NOT_FOUND', 'STORE_NOT_FOUND', 'No such branch in this selection.');
    }
    const cityId = f.cityId ?? store?.cityId;
    const city = cityId ? await this.cities.get(cityId) : null;
    if (f.cityId && city?.marketId !== market.id) {
      throw new DomainError('NOT_FOUND', 'CITY_NOT_FOUND', 'No such city in this market.');
    }
    const timezone = city?.timezone ?? (await this.markets.timezoneOf(market.id));
    const period = await this.period(timezone, f);
    const storeIds = store
      ? [store.storeId]
      : city
        ? await this.merchants.storeIdsOfCity(city.id)
        : undefined;
    return {
      market,
      period,
      scope: { marketId: market.id, ...(storeIds ? { storeIds } : {}) },
    };
  }

  private async period(timezone: string, f: InsightsFilter): Promise<CalendarPeriod> {
    const invalid = (message: string) =>
      new DomainError('INVALID_INPUT', 'INSIGHTS_PERIOD_INVALID', message);
    const { today, before } = await calendarToday(this.prisma, timezone, (f.days ?? 1) - 1);
    if (f.days !== undefined) {
      if (f.from || f.to) throw invalid('Send either days, or from and to.');
      return calendarPeriod(this.prisma, timezone, before, today);
    }
    const { from, to } = f;
    if (!from || !to) throw invalid('Send either days, or from and to.');
    // ISO dates compare as text.
    if (from > to || to > today) {
      throw invalid('The period must end today or earlier, and not before it starts.');
    }
    const days = (Date.parse(to) - Date.parse(from)) / 86_400_000 + 1;
    if (days > MAX_DAYS) {
      throw new DomainError(
        'INVALID_INPUT',
        'INSIGHTS_PERIOD_TOO_LONG',
        `Choose at most ${MAX_DAYS} days.`,
      );
    }
    return calendarPeriod(this.prisma, timezone, from, to);
  }
}

function deliveryView(t: DeliveryTotals, doorToDoor: DurationFigures) {
  return {
    deliveries: t.deliveries,
    delivered: t.delivered,
    failed: t.failed,
    cancelled: t.cancelled,
    open: t.open,
    escalated: t.escalated,
    offers: t.offers,
    accepted: t.accepted,
    doorToDoor,
    search: {
      count: t.searchCount,
      medianSeconds: t.searchMedianSeconds,
      p90Seconds: t.searchP90Seconds,
    },
    storeWait: {
      count: t.storeWaitCount,
      medianSeconds: t.storeWaitMedianSeconds,
      p90Seconds: t.storeWaitP90Seconds,
    },
    ride: {
      count: t.rideCount,
      medianSeconds: t.rideMedianSeconds,
      p90Seconds: t.rideP90Seconds,
    },
  };
}
