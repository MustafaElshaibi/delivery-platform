import { Injectable } from '@nestjs/common';
import { PrismaService, type TransactionClient } from '../../platform/database/prisma.service.js';
import { type LatLng, validatePoint } from './domain/geo-rules.js';

export type { LatLng } from './domain/geo-rules.js';

/** The most specific active service area that covers a point. */
export interface CoveringArea {
  areaId: string;
  areaName: string;
  cityId: string;
  cityCode: string;
  /** IANA zone of the city (business hours, reports). */
  timezone: string;
}

/**
 * Public contract of the geo module (AGENTS.md §2): coverage checks for catalog browsing,
 * checkout and dispatch. Only ACTIVE areas in ACTIVE cities count. When areas overlap, the
 * smallest one wins (the most specific).
 */
@Injectable()
export class ServiceAreaQueries {
  constructor(private readonly prisma: PrismaService) {}

  async findAreaFor(
    point: LatLng,
    db: TransactionClient = this.prisma,
  ): Promise<CoveringArea | null> {
    const { lat, lng } = validatePoint(point);
    const rows = await db.$queryRaw<CoveringArea[]>`
      SELECT sa.id AS "areaId", sa.name AS "areaName",
             c.id AS "cityId", c.code AS "cityCode", c.timezone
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

  async isCovered(point: LatLng, db: TransactionClient = this.prisma): Promise<boolean> {
    return (await this.findAreaFor(point, db)) !== null;
  }
}
