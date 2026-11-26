import { Injectable } from '@nestjs/common';
import { DomainError } from '../../../common/errors/domain-error.js';
import { AuditLogService } from '../../../platform/audit/audit-log.service.js';
import {
  PrismaService,
  type TransactionClient,
} from '../../../platform/database/prisma.service.js';
import type { Principal, RequestContext } from '../../identity/identity.public.js';
import {
  boundaryVertexCount,
  cleanName,
  type MultiPolygonGeoJson,
  parseBoundary,
  validateCityCode,
  validateTimezone,
} from '../domain/geo-rules.js';

export type GeoStatusValue = 'ACTIVE' | 'INACTIVE';
export const GEO_STATUSES: readonly GeoStatusValue[] = ['ACTIVE', 'INACTIVE'];

export interface CityView {
  id: string;
  code: string;
  nameAr: string;
  nameEn: string;
  timezone: string;
  status: GeoStatusValue;
  /** Settlement market (D-004). Null only for cities created before markets existed. */
  marketId: string | null;
  /** Administrative region (D-004 hierarchy). Null only for cities created before regions. */
  regionId: string | null;
  createdAt: Date;
  updatedAt: Date;
}

export interface ServiceAreaView {
  id: string;
  cityId: string;
  name: string;
  status: GeoStatusValue;
  boundary: MultiPolygonGeoJson;
  /** Geodesic area in km², rounded to 3 decimals. */
  areaKm2: number;
  /**
   * DC-003: active areas of cities in OTHER markets that overlap this one. Allowed when
   * intentional; customers there must pick a market when browsing.
   */
  crossMarketOverlaps: AreaOverlap[];
  createdAt: Date;
  updatedAt: Date;
}

export interface AreaOverlap {
  areaId: string;
  areaName: string;
  cityCode: string;
  marketCode: string;
}

export interface CreateCityInput {
  code: string;
  nameAr: string;
  nameEn: string;
  timezone: string;
  marketId: string;
  /** Region in the market's country. */
  regionId: string;
  status?: GeoStatusValue;
}
/**
 * A city's market is fixed once created (orders and settlements depend on it). Its region can be
 * set once, for cities created before regions existed.
 */
export type UpdateCityInput = Partial<Omit<CreateCityInput, 'code' | 'marketId'>>;

export interface CreateAreaInput {
  name: string;
  boundary: unknown;
  status?: GeoStatusValue;
}
export type UpdateAreaInput = Partial<CreateAreaInput>;

interface AreaRow {
  id: string;
  cityId: string;
  name: string;
  status: GeoStatusValue;
  boundary: MultiPolygonGeoJson;
  areaKm2: number;
  createdAt: Date;
  updatedAt: Date;
}

const cityNotFound = () => new DomainError('NOT_FOUND', 'CITY_NOT_FOUND', 'City not found.');
const areaNotFound = () =>
  new DomainError('NOT_FOUND', 'SERVICE_AREA_NOT_FOUND', 'Service area not found.');
const areaNameTaken = () =>
  new DomainError(
    'CONFLICT',
    'SERVICE_AREA_NAME_TAKEN',
    'Another service area in this city already has that name.',
  );
const nothingToUpdate = () =>
  new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'Nothing to update.', [
    { issue: 'send at least one field' },
  ]);

function isUniqueViolation(error: unknown, constraint?: string): boolean {
  const e = error as { code?: string; message?: string } | null;
  if (e?.code === 'P2002') return true;
  // Raw queries surface the PostgreSQL error text instead of P2002.
  const text = String(e?.message ?? '');
  return /23505|duplicate key/.test(text) && (!constraint || text.includes(constraint));
}

/**
 * Platform administration of cities and service areas (T-GEO-001). Every change is audited in
 * the same transaction. Service-area boundaries are PostGIS geography, so they are written and
 * read with parameterised raw SQL; all spatial functions are schema-qualified (`extensions.`).
 */
@Injectable()
export class GeoAdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditLogService,
  ) {}

  async listCities(): Promise<CityView[]> {
    return this.prisma.city.findMany({ orderBy: { code: 'asc' } });
  }

  async createCity(
    actor: Principal,
    input: CreateCityInput,
    ctx: RequestContext,
  ): Promise<CityView> {
    const data = {
      code: validateCityCode(input.code),
      nameAr: cleanName(input.nameAr, 'nameAr'),
      nameEn: cleanName(input.nameEn, 'nameEn'),
      timezone: validateTimezone(input.timezone),
      marketId: input.marketId,
      regionId: input.regionId,
      status: input.status ?? 'INACTIVE',
    };
    try {
      return await this.prisma.$transaction(async (tx) => {
        const market = await tx.market.findUnique({
          where: { id: data.marketId },
          select: { id: true, countryCode: true },
        });
        if (!market) throw new DomainError('NOT_FOUND', 'MARKET_NOT_FOUND', 'Market not found.');
        await assertRegionFits(tx, data.regionId, market.countryCode, data.status);
        await assertKnownTimezone(tx, data.timezone);
        const city = await tx.city.create({ data });
        await this.record(tx, actor, ctx, 'geo.city_created', 'city', city.id, {
          code: city.code,
          status: city.status,
          marketId: city.marketId,
        });
        return city;
      });
    } catch (error) {
      if (isUniqueViolation(error)) {
        throw new DomainError(
          'CONFLICT',
          'CITY_CODE_TAKEN',
          'A city with this code already exists.',
        );
      }
      throw error;
    }
  }

  async updateCity(
    actor: Principal,
    cityId: string,
    input: UpdateCityInput,
    ctx: RequestContext,
  ): Promise<CityView> {
    const data: UpdateCityInput = {};
    if (input.nameAr !== undefined) data.nameAr = cleanName(input.nameAr, 'nameAr');
    if (input.nameEn !== undefined) data.nameEn = cleanName(input.nameEn, 'nameEn');
    if (input.timezone !== undefined) data.timezone = validateTimezone(input.timezone);
    if (input.status !== undefined) data.status = input.status;
    if (input.regionId !== undefined) data.regionId = input.regionId;
    if (Object.keys(data).length === 0) throw nothingToUpdate();

    return this.prisma.$transaction(async (tx) => {
      const existing = await tx.city.findUnique({
        where: { id: cityId },
        include: { market: { select: { countryCode: true } } },
      });
      if (!existing) throw cityNotFound();
      if (data.regionId !== undefined && existing.regionId && data.regionId !== existing.regionId) {
        throw new DomainError('CONFLICT', 'REGION_FIXED', 'A city cannot move to another region.');
      }
      const regionId = data.regionId ?? existing.regionId;
      if (!regionId) {
        // Rows created before regions: every edit must set the region (NOT VALID CHECK).
        throw new DomainError('INVALID_INPUT', 'REGION_REQUIRED', 'Choose the city’s region.', [
          { field: 'regionId', issue: 'required' },
        ]);
      }
      await assertRegionFits(
        tx,
        regionId,
        existing.market?.countryCode ?? null,
        data.status ?? existing.status,
      );
      if (data.timezone !== undefined) await assertKnownTimezone(tx, data.timezone);
      const city = await tx.city.update({ where: { id: cityId }, data });
      await this.record(tx, actor, ctx, 'geo.city_updated', 'city', cityId, {
        changed: Object.keys(data),
        ...(data.status ? { status: data.status } : {}),
      });
      return city;
    });
  }

  async listAreas(cityId: string): Promise<ServiceAreaView[]> {
    const city = await this.prisma.city.findUnique({ where: { id: cityId }, select: { id: true } });
    if (!city) throw cityNotFound();
    const rows = await this.prisma.$queryRaw<AreaRow[]>`
      SELECT id, city_id AS "cityId", name, status::text AS status,
             extensions.ST_AsGeoJSON(boundary)::json AS boundary,
             extensions.ST_Area(boundary) / 1e6 AS "areaKm2",
             created_at AS "createdAt", updated_at AS "updatedAt"
        FROM service_areas
       WHERE city_id = ${cityId}::uuid
       ORDER BY name`;
    const overlaps = await this.overlapsOf(
      this.prisma,
      rows.map((r) => r.id),
    );
    return rows.map((r) => toView(r, overlaps.get(r.id) ?? []));
  }

  /**
   * Overlaps with active areas of other markets (shared edges do not count), at most 10 per area.
   * ST_Intersects uses the GiST index; the touch test only runs on its hits.
   */
  private async overlapsOf(
    db: TransactionClient,
    areaIds: string[],
  ): Promise<Map<string, AreaOverlap[]>> {
    if (areaIds.length === 0) return new Map();
    const rows = await db.$queryRaw<(AreaOverlap & { ofId: string })[]>`
      SELECT "ofId", "areaId", "areaName", "cityCode", "marketCode" FROM (
        SELECT a.id AS "ofId", o.id AS "areaId", o.name AS "areaName",
               co.code AS "cityCode", mo.code AS "marketCode",
               row_number() OVER (PARTITION BY a.id ORDER BY mo.code, co.code, o.name) AS n
          FROM service_areas a
          JOIN cities ca ON ca.id = a.city_id
          JOIN service_areas o ON o.id <> a.id AND o.status = 'ACTIVE'
               AND extensions.ST_Intersects(a.boundary, o.boundary)
          JOIN cities co ON co.id = o.city_id AND co.status = 'ACTIVE'
          JOIN markets mo ON mo.id = co.market_id
         WHERE a.id = ANY(${areaIds}::uuid[])
           AND co.market_id IS DISTINCT FROM ca.market_id
           AND NOT extensions.ST_Touches(a.boundary::extensions.geometry, o.boundary::extensions.geometry)
      ) ranked
       WHERE n <= 10`;
    const byArea = new Map<string, AreaOverlap[]>();
    for (const { ofId, ...overlap } of rows) {
      byArea.set(ofId, [...(byArea.get(ofId) ?? []), overlap]);
    }
    return byArea;
  }

  async createArea(
    actor: Principal,
    cityId: string,
    input: CreateAreaInput,
    ctx: RequestContext,
  ): Promise<ServiceAreaView> {
    const name = cleanName(input.name, 'name');
    const boundary = parseBoundary(input.boundary);
    const status = input.status ?? 'INACTIVE';
    const json = JSON.stringify(boundary);

    return this.prisma.$transaction(async (tx) => {
      const city = await tx.city.findUnique({ where: { id: cityId }, select: { id: true } });
      if (!city) throw cityNotFound();
      await assertValidGeometry(tx, json);
      const inserted = await tx.$queryRaw<{ id: string }[]>`
        INSERT INTO service_areas (city_id, name, boundary, status)
        VALUES (${cityId}::uuid, ${name},
                extensions.ST_Multi(extensions.ST_SetSRID(extensions.ST_GeomFromGeoJSON(${json}), 4326))::extensions.geography,
                ${status}::"GeoStatus")
        ON CONFLICT (city_id, name) DO NOTHING
        RETURNING id`;
      const id = inserted[0]?.id;
      if (!id) throw areaNameTaken();
      await this.record(tx, actor, ctx, 'geo.area_created', 'service_area', id, {
        cityId,
        name,
        status,
        vertices: boundaryVertexCount(boundary),
      });
      return this.loadArea(tx, id);
    });
  }

  async updateArea(
    actor: Principal,
    areaId: string,
    input: UpdateAreaInput,
    ctx: RequestContext,
  ): Promise<ServiceAreaView> {
    const name = input.name === undefined ? null : cleanName(input.name, 'name');
    const boundary = input.boundary === undefined ? null : parseBoundary(input.boundary);
    const status = input.status ?? null;
    if (name === null && boundary === null && status === null) throw nothingToUpdate();
    const json = boundary === null ? null : JSON.stringify(boundary);

    try {
      return await this.prisma.$transaction(async (tx) => {
        if (json !== null) await assertValidGeometry(tx, json);
        const updated = await tx.$queryRaw<{ id: string; cityId: string }[]>`
          UPDATE service_areas
             SET name = COALESCE(${name}::text, name),
                 status = COALESCE(${status}::"GeoStatus", status),
                 boundary = CASE WHEN ${json}::text IS NULL THEN boundary
                   ELSE extensions.ST_Multi(extensions.ST_SetSRID(
                          extensions.ST_GeomFromGeoJSON(${json}::text), 4326))::extensions.geography END,
                 updated_at = now()
           WHERE id = ${areaId}::uuid
       RETURNING id, city_id AS "cityId"`;
        const row = updated[0];
        if (!row) throw areaNotFound();
        await this.record(tx, actor, ctx, 'geo.area_updated', 'service_area', areaId, {
          cityId: row.cityId,
          changed: [
            ...(name !== null ? ['name'] : []),
            ...(status !== null ? ['status'] : []),
            ...(boundary !== null ? ['boundary'] : []),
          ],
          ...(status !== null ? { status } : {}),
          ...(boundary !== null ? { vertices: boundaryVertexCount(boundary) } : {}),
        });
        return this.loadArea(tx, areaId);
      });
    } catch (error) {
      if (isUniqueViolation(error, 'service_areas_city_id_name_key')) throw areaNameTaken();
      throw error;
    }
  }

  private async loadArea(tx: TransactionClient, id: string): Promise<ServiceAreaView> {
    const rows = await tx.$queryRaw<AreaRow[]>`
      SELECT id, city_id AS "cityId", name, status::text AS status,
             extensions.ST_AsGeoJSON(boundary)::json AS boundary,
             extensions.ST_Area(boundary) / 1e6 AS "areaKm2",
             created_at AS "createdAt", updated_at AS "updatedAt"
        FROM service_areas
       WHERE id = ${id}::uuid`;
    const row = rows[0];
    if (!row) throw areaNotFound();
    return toView(row, (await this.overlapsOf(tx, [id])).get(id) ?? []);
  }

  private record(
    tx: TransactionClient,
    actor: Principal,
    ctx: RequestContext,
    action: string,
    resourceType: string,
    resourceId: string,
    metadata: Record<string, unknown>,
  ): Promise<void> {
    return this.audit.record(
      {
        actorType: 'USER',
        actorId: actor.userId,
        action,
        resourceType,
        resourceId,
        requestId: ctx.requestId ?? null,
        metadata,
      },
      tx,
    );
  }
}

/**
 * The region exists, is in the market's country, and is active when the city is to be active
 * (the database trigger checks the country too).
 */
async function assertRegionFits(
  tx: TransactionClient,
  regionId: string,
  marketCountry: string | null,
  cityStatus: GeoStatusValue,
): Promise<void> {
  const region = await tx.region.findUnique({ where: { id: regionId } });
  if (!region)
    throw new DomainError('NOT_FOUND', 'REGION_NOT_FOUND', 'This region does not exist.');
  if (!marketCountry) {
    throw new DomainError(
      'CONFLICT',
      'MARKET_COUNTRY_REQUIRED',
      'Set the market’s country before adding cities to it.',
    );
  }
  if (region.countryCode !== marketCountry) {
    throw new DomainError(
      'INVALID_INPUT',
      'REGION_NOT_IN_MARKET_COUNTRY',
      'The region is not in the market’s country.',
      [{ field: 'regionId', issue: `region in ${region.countryCode}, market in ${marketCountry}` }],
    );
  }
  if (cityStatus === 'ACTIVE' && region.status !== 'ACTIVE') {
    throw new DomainError(
      'CONFLICT',
      'PARENT_INACTIVE',
      'Activate the region first: nothing becomes active below an inactive level.',
    );
  }
}

function toView(row: AreaRow, crossMarketOverlaps: AreaOverlap[]): ServiceAreaView {
  return { ...row, areaKm2: Math.round(Number(row.areaKm2) * 1000) / 1000, crossMarketOverlaps };
}

/**
 * Self-intersections, duplicate rings and similar problems need PostGIS to detect. Checking
 * here returns a clear 400 with the reason; the table CHECK constraint is the backstop.
 */
async function assertValidGeometry(tx: TransactionClient, json: string): Promise<void> {
  const [result] = await tx.$queryRaw<{ valid: boolean; reason: string }[]>`
    SELECT extensions.ST_IsValid(g) AS valid, extensions.ST_IsValidReason(g) AS reason
      FROM (SELECT extensions.ST_SetSRID(extensions.ST_GeomFromGeoJSON(${json}::text), 4326) AS g) AS s`;
  if (!result?.valid) {
    throw new DomainError(
      'INVALID_INPUT',
      'INVALID_BOUNDARY',
      'The service-area boundary is not a valid shape.',
      [{ field: 'boundary', issue: result?.reason ?? 'invalid geometry' }],
    );
  }
}

/**
 * PostgreSQL's zone list is the source of truth (the table trigger checks the same list).
 * Intl accepts names case-insensitively and Node's ICU data can differ from the server's tzdata,
 * so without this a name that passes `validateTimezone` could still fail as a 500.
 */
async function assertKnownTimezone(tx: TransactionClient, timezone: string): Promise<void> {
  const rows = await tx.$queryRaw<{ ok: number }[]>`
    SELECT 1 AS ok FROM pg_timezone_names WHERE name = ${timezone} LIMIT 1`;
  if (rows.length === 0) {
    throw new DomainError('INVALID_INPUT', 'INVALID_TIMEZONE', 'Time zone is not valid.', [
      { field: 'timezone', issue: 'must be an IANA time zone such as Asia/Aden (exact case)' },
    ]);
  }
}
