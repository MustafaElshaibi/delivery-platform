import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../../platform/database/prisma.service.js';
import {
  type LatLng,
  type MultiPolygonGeoJson as AreaShape,
  validatePoint,
} from './domain/geo-rules.js';

export type { LatLng, MultiPolygonGeoJson as AreaShape } from './domain/geo-rules.js';

/** The most specific active service area that covers a point. */
export interface CoveringArea {
  areaId: string;
  areaName: string;
  cityId: string;
  cityCode: string;
  /** IANA zone of the city (business hours, reports). */
  timezone: string;
  /** Settlement market of the city (D-004); null only for legacy cities. */
  marketId: string | null;
}

/**
 * An active settlement market serving a point: the market and its cities whose active service
 * areas cover it (DC-003). Only ACTIVE markets, cities and areas count.
 */
export interface MarketAtPoint {
  marketId: string;
  marketCode: string;
  marketName: string;
  currencyCode: string;
  countryCode: string | null;
  languages: string[];
  defaultLanguage: string;
  cityIds: string[];
}

/** Market facts other modules snapshot onto orders and financial rows (D-003a, D-004). */
export interface MarketInfo {
  id: string;
  code: string;
  currencyCode: string;
  currencyExponent: number;
  countryCode: string | null;
  cashRoundingMinor: bigint;
  active: boolean;
}

/**
 * Public contract of the geo module (AGENTS.md §2): coverage checks for catalog browsing,
 * checkout and dispatch. Only ACTIVE areas in ACTIVE cities count. When areas overlap, the
 * smallest one wins (the most specific).
 */
@Injectable()
export class ServiceAreaQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** City (and so market) of a service area, for pricing-rule scope checks. */
  async get(
    areaId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ id: string; cityId: string; active: boolean } | null> {
    const area = await db.serviceArea.findUnique({
      where: { id: areaId },
      select: { id: true, cityId: true, status: true },
    });
    return area ? { id: area.id, cityId: area.cityId, active: area.status === 'ACTIVE' } : null;
  }

  async findAreaFor(
    point: LatLng,
    db: TransactionClient = this.prisma,
  ): Promise<CoveringArea | null> {
    const { lat, lng } = validatePoint(point);
    const rows = await db.$queryRaw<CoveringArea[]>`
      SELECT sa.id AS "areaId", sa.name AS "areaName",
             c.id AS "cityId", c.code AS "cityCode", c.timezone, c.market_id AS "marketId"
        FROM service_areas sa
        JOIN cities c ON c.id = sa.city_id
       WHERE sa.status = 'ACTIVE' AND c.status = 'ACTIVE'
         AND extensions.ST_Covers(
               sa.boundary,
               extensions.ST_SetSRID(extensions.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::extensions.geography)
       ORDER BY extensions.ST_Area(sa.boundary) ASC, sa.id
       LIMIT 1`;
    return rows[0] ?? null;
  }

  /**
   * DC-003: the active markets serving a point, each with its covering cities. Usually one. Two
   * or more means service areas of different settlement markets overlap there: callers must not
   * guess (browse asks for an explicit market; choosing a branch fixes its market for checkout).
   */
  async marketsAt(point: LatLng, db: TransactionClient = this.prisma): Promise<MarketAtPoint[]> {
    const { lat, lng } = validatePoint(point);
    return db.$queryRaw<MarketAtPoint[]>`
      SELECT m.id AS "marketId", m.code AS "marketCode", m.name AS "marketName",
             m.currency_code AS "currencyCode", m.country_code AS "countryCode",
             m.languages, m.default_language AS "defaultLanguage", array_agg(DISTINCT c.id) AS "cityIds"
        FROM service_areas sa
        JOIN cities c ON c.id = sa.city_id
        JOIN markets m ON m.id = c.market_id
       WHERE sa.status = 'ACTIVE' AND c.status = 'ACTIVE' AND m.status = 'ACTIVE'
         AND extensions.ST_Covers(
               sa.boundary,
               extensions.ST_SetSRID(extensions.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::extensions.geography)
       GROUP BY m.id
       ORDER BY m.code`;
  }

  /**
   * The active city whose areas cover the point, or else are nearest to it within `meters`: for
   * choosing what to show around a place (its map), never for coverage or prices.
   */
  async cityNear(
    point: LatLng,
    meters: number,
    db: TransactionClient = this.prisma,
  ): Promise<{ cityId: string; marketId: string | null } | null> {
    const { lat, lng } = validatePoint(point);
    const rows = await db.$queryRaw<{ cityId: string; marketId: string | null }[]>`
      SELECT c.id AS "cityId", c.market_id AS "marketId"
        FROM service_areas sa
        JOIN cities c ON c.id = sa.city_id
       CROSS JOIN (SELECT extensions.ST_SetSRID(
                     extensions.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326
                   )::extensions.geography AS at) p
       WHERE sa.status = 'ACTIVE' AND c.status = 'ACTIVE'
         AND extensions.ST_DWithin(sa.boundary, p.at, ${meters}::float8)
       ORDER BY extensions.ST_Distance(sa.boundary, p.at), extensions.ST_Area(sa.boundary), sa.id
       LIMIT 1`;
    return rows[0] ?? null;
  }

  /** Whether an active area of this city covers the point (delivery coverage for a branch). */
  async coversInCity(
    point: LatLng,
    cityId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ areaId: string } | null> {
    const { lat, lng } = validatePoint(point);
    const rows = await db.$queryRaw<{ areaId: string }[]>`
      SELECT sa.id AS "areaId"
        FROM service_areas sa
        JOIN cities c ON c.id = sa.city_id
       WHERE sa.city_id = ${cityId}::uuid AND sa.status = 'ACTIVE' AND c.status = 'ACTIVE'
         AND extensions.ST_Covers(
               sa.boundary,
               extensions.ST_SetSRID(extensions.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::extensions.geography)
       ORDER BY extensions.ST_Area(sa.boundary) ASC, sa.id
       LIMIT 1`;
    return rows[0] ?? null;
  }

  /** {@link coversInCity} for many points in one query; a point in no area is absent. */
  async zonesOf(
    points: readonly { id: string; cityId: string; lat: number; lng: number }[],
  ): Promise<Map<string, string>> {
    if (points.length === 0) return new Map();
    const rows = await this.prisma.$queryRaw<{ id: string; areaId: string }[]>`
      SELECT DISTINCT ON (p.id) p.id, sa.id AS "areaId"
        FROM unnest(${points.map((p) => p.id)}::uuid[], ${points.map((p) => p.cityId)}::uuid[],
                    ${points.map((p) => p.lat)}::float8[], ${points.map((p) => p.lng)}::float8[])
             AS p(id, city_id, lat, lng)
        JOIN cities c ON c.id = p.city_id AND c.status = 'ACTIVE'
        JOIN service_areas sa ON sa.city_id = c.id AND sa.status = 'ACTIVE'
         AND extensions.ST_Covers(
               sa.boundary,
               extensions.ST_SetSRID(extensions.ST_MakePoint(p.lng, p.lat), 4326)::extensions.geography)
       ORDER BY p.id, extensions.ST_Area(sa.boundary) ASC, sa.id`;
    return new Map(rows.map((r) => [r.id, r.areaId]));
  }

  /**
   * Every active area (in an active city) covering the point, most specific (smallest) first,
   * optionally only in some cities. Branch coverage (T-GEO-008) picks among them.
   */
  async areasAt(
    point: LatLng,
    cityIds?: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<{ areaId: string; cityId: string }[]> {
    const { lat, lng } = validatePoint(point);
    if (cityIds && cityIds.length === 0) return [];
    const rows = await db.$queryRaw<{ areaId: string; cityId: string }[]>`
      SELECT sa.id AS "areaId", sa.city_id AS "cityId"
        FROM service_areas sa
        JOIN cities c ON c.id = sa.city_id
       WHERE sa.status = 'ACTIVE' AND c.status = 'ACTIVE'
         AND extensions.ST_Covers(
               sa.boundary,
               extensions.ST_SetSRID(extensions.ST_MakePoint(${lng}::float8, ${lat}::float8), 4326)::extensions.geography)
       ORDER BY extensions.ST_Area(sa.boundary) ASC, sa.id`;
    return cityIds ? rows.filter((r) => cityIds.includes(r.cityId)) : rows;
  }

  /** The areas with these ids (any status), for checking a branch coverage setting. */
  async byIds(
    ids: readonly string[],
    db: TransactionClient = this.prisma,
  ): Promise<{ id: string; cityId: string; name: string; active: boolean }[]> {
    if (ids.length === 0) return [];
    const rows = await db.serviceArea.findMany({
      where: { id: { in: [...ids] } },
      select: { id: true, cityId: true, name: true, status: true },
    });
    return rows.map((r) => ({
      id: r.id,
      cityId: r.cityId,
      name: r.name,
      active: r.status === 'ACTIVE',
    }));
  }

  /** Service areas of these cities, for pickers in other modules' admin screens. */
  async listInCities(
    cityIds: readonly string[],
  ): Promise<{ id: string; name: string; cityId: string; active: boolean }[]> {
    if (cityIds.length === 0) return [];
    const rows = await this.prisma.serviceArea.findMany({
      where: { cityId: { in: [...cityIds] } },
      orderBy: [{ cityId: 'asc' }, { name: 'asc' }],
      select: { id: true, name: true, cityId: true, status: true },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cityId: r.cityId,
      active: r.status === 'ACTIVE',
    }));
  }

  /** The shapes of these cities' areas, for drawing them on a map. */
  async shapesInCities(
    cityIds: readonly string[],
  ): Promise<{ id: string; name: string; cityId: string; active: boolean; boundary: AreaShape }[]> {
    if (cityIds.length === 0) return [];
    return this.prisma.$queryRaw`
      SELECT id, name, city_id AS "cityId", status = 'ACTIVE' AS active,
             extensions.ST_AsGeoJSON(boundary, 6)::json AS boundary
        FROM service_areas
       WHERE city_id = ANY(${[...cityIds]}::uuid[])
       ORDER BY extensions.ST_Area(boundary) DESC, id`;
  }

  async isCovered(point: LatLng, db: TransactionClient = this.prisma): Promise<boolean> {
    return (await this.findAreaFor(point, db)) !== null;
  }
}

@Injectable()
export class MarketQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** All markets, for pickers in other modules' admin screens. */
  async list(): Promise<{ id: string; code: string; name: string; currencyCode: string }[]> {
    return this.prisma.market.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, name: true, currencyCode: true },
    });
  }

  /** Names of markets for lists and reports. */
  async names(ids: readonly string[]): Promise<Map<string, string>> {
    const rows = await this.prisma.market.findMany({
      where: { id: { in: [...new Set(ids)] } },
      select: { id: true, name: true },
    });
    return new Map(rows.map((m) => [m.id, m.name]));
  }

  /** `list()` with each currency's minor-unit digits, for one whole-list read (no per-market query). */
  async listWithCurrency(): Promise<
    { id: string; code: string; name: string; currencyCode: string; currencyExponent: number }[]
  > {
    const rows = await this.prisma.market.findMany({
      orderBy: { code: 'asc' },
      select: {
        id: true,
        code: true,
        name: true,
        currencyCode: true,
        currency: { select: { exponent: true } },
      },
    });
    return rows.map(({ currency, ...market }) => ({
      ...market,
      currencyExponent: currency.exponent,
    }));
  }

  /** The clock a market's business days follow: the zone most of its cities are in, else UTC. */
  async timezoneOf(marketId: string): Promise<string> {
    const [row] = await this.prisma.$queryRaw<{ timezone: string }[]>`
      SELECT timezone FROM cities WHERE market_id = ${marketId}::uuid
       GROUP BY timezone ORDER BY count(*) DESC, timezone LIMIT 1`;
    return row?.timezone ?? 'UTC';
  }

  /**
   * Every market with the clock its business days follow: the zone most of its cities are in
   * (UTC while it has none).
   */
  async listWithTimezone(): Promise<
    { id: string; code: string; name: string; active: boolean; timezone: string }[]
  > {
    return this.prisma.$queryRaw`
      SELECT m.id::text AS id, m.code, m.name, m.status = 'ACTIVE' AS active,
             coalesce((SELECT c.timezone FROM cities c WHERE c.market_id = m.id
                        GROUP BY c.timezone ORDER BY count(*) DESC, c.timezone LIMIT 1),
                      'UTC') AS timezone
        FROM markets m
       ORDER BY m.code`;
  }

  /** Every market with the country it settles in, in code order (one query). */
  async listWithCountry(): Promise<{ id: string; code: string; countryCode: string | null }[]> {
    return this.prisma.market.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, countryCode: true },
    });
  }

  /** Ids of the markets settling in a country, whatever their status. */
  async inCountry(countryCode: string, db: TransactionClient = this.prisma): Promise<string[]> {
    const rows = await db.market.findMany({ where: { countryCode }, select: { id: true } });
    return rows.map((r) => r.id);
  }

  /** The market's default language (`ar`, `en`, …) and country, for message text (T-NOTIFY-002). */
  async languageOf(
    marketId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ defaultLanguage: string; countryCode: string | null } | null> {
    const m = await db.market.findUnique({
      where: { id: marketId },
      select: { defaultLanguage: true, countryCode: true },
    });
    return m;
  }

  async get(marketId: string, db: TransactionClient = this.prisma): Promise<MarketInfo | null> {
    const m = await db.market.findUnique({
      where: { id: marketId },
      include: { currency: { select: { exponent: true } } },
    });
    if (!m) return null;
    return {
      id: m.id,
      code: m.code,
      currencyCode: m.currencyCode,
      currencyExponent: m.currency.exponent,
      countryCode: m.countryCode,
      cashRoundingMinor: m.cashRoundingMinor,
      active: m.status === 'ACTIVE',
    };
  }
}

/** City facts other modules need (merchants: branch market check, opening-hours time zone). */
export interface CityInfo {
  id: string;
  code: string;
  marketId: string | null;
  regionId: string | null;
  timezone: string;
  active: boolean;
}

@Injectable()
export class CityQueries {
  constructor(private readonly prisma: PrismaService) {}

  /** All cities, for pickers in other modules' admin screens. */
  async list(
    db: TransactionClient = this.prisma,
  ): Promise<
    { id: string; code: string; nameEn: string; nameAr: string; marketId: string | null }[]
  > {
    return db.city.findMany({
      orderBy: { code: 'asc' },
      select: { id: true, code: true, nameEn: true, nameAr: true, marketId: true },
    });
  }

  /** Active cities of active markets, by name: the choices a courier applicant has. */
  async listServed(): Promise<{ id: string; nameAr: string; nameEn: string }[]> {
    return this.prisma.city.findMany({
      where: { status: 'ACTIVE', market: { status: 'ACTIVE' } },
      orderBy: [{ nameEn: 'asc' }, { id: 'asc' }],
      select: { id: true, nameAr: true, nameEn: true },
    });
  }

  /** Active cities of active markets with their market, by name: where a store can be added. */
  async listServedWithMarket(): Promise<
    { id: string; marketId: string; nameAr: string; nameEn: string }[]
  > {
    const rows = await this.prisma.city.findMany({
      where: { status: 'ACTIVE', market: { status: 'ACTIVE' } },
      orderBy: [{ nameEn: 'asc' }, { id: 'asc' }],
      select: { id: true, marketId: true, nameAr: true, nameEn: true },
    });
    return rows.flatMap((c) => (c.marketId ? [{ ...c, marketId: c.marketId }] : []));
  }

  async get(cityId: string, db: TransactionClient = this.prisma): Promise<CityInfo | null> {
    const c = await db.city.findUnique({ where: { id: cityId } });
    return c
      ? {
          id: c.id,
          code: c.code,
          marketId: c.marketId,
          regionId: c.regionId,
          timezone: c.timezone,
          active: c.status === 'ACTIVE',
        }
      : null;
  }

  async timezones(
    cityIds: string[],
    db: TransactionClient = this.prisma,
  ): Promise<Map<string, string>> {
    const rows = await db.city.findMany({
      where: { id: { in: cityIds } },
      select: { id: true, timezone: true },
    });
    return new Map(rows.map((r) => [r.id, r.timezone]));
  }
}

/** Region facts and pickers (policy scopes). */
@Injectable()
export class RegionQueries {
  constructor(private readonly prisma: PrismaService) {}

  async list(): Promise<{ id: string; code: string; nameEn: string; countryCode: string }[]> {
    return this.prisma.region.findMany({
      orderBy: [{ countryCode: 'asc' }, { code: 'asc' }],
      select: { id: true, code: true, nameEn: true, countryCode: true },
    });
  }

  async get(
    regionId: string,
    db: TransactionClient = this.prisma,
  ): Promise<{ id: string; countryCode: string } | null> {
    return db.region.findUnique({
      where: { id: regionId },
      select: { id: true, countryCode: true },
    });
  }
}

/** Countries and service areas by name, for pickers in other modules' admin screens. */
@Injectable()
export class GeoDirectory {
  constructor(private readonly prisma: PrismaService) {}

  async countries(): Promise<{ code: string; nameEn: string }[]> {
    return this.prisma.country.findMany({
      orderBy: { code: 'asc' },
      select: { code: true, nameEn: true },
    });
  }

  async serviceAreas(): Promise<
    { id: string; name: string; cityId: string; cityName: string; marketId: string | null }[]
  > {
    const rows = await this.prisma.serviceArea.findMany({
      orderBy: [{ city: { code: 'asc' } }, { name: 'asc' }],
      select: { id: true, name: true, cityId: true, city: true },
    });
    return rows.map((r) => ({
      id: r.id,
      name: r.name,
      cityId: r.cityId,
      cityName: r.city.nameEn,
      marketId: r.city.marketId,
    }));
  }

  async serviceArea(id: string): Promise<{ id: string; cityId: string } | null> {
    return this.prisma.serviceArea.findUnique({
      where: { id },
      select: { id: true, cityId: true },
    });
  }
}

export {
  MarketReadiness,
  type MarketReadinessCheck,
  type ReadinessItem,
} from './application/market-readiness.js';
