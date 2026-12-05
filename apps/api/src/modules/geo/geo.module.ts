import { Module } from '@nestjs/common';
import { GeoAdminService } from './application/geo-admin.service.js';
import { HierarchyAdminService } from './application/hierarchy-admin.service.js';
import { MarketAdminService } from './application/market-admin.service.js';
import { MarketReadiness } from './application/market-readiness.js';
import {
  CityQueries,
  GeoDirectory,
  MarketQueries,
  RegionQueries,
  ServiceAreaQueries,
} from './geo.public.js';
import { AdminGeoController } from './presentation/admin-geo.controller.js';
import { PublicCoverageController } from './presentation/public-coverage.controller.js';

/**
 * Geography (T-GEO-001). Owns: cities, service_areas (PostGIS in the `extensions` schema).
 * Public contract: ServiceAreaQueries in geo.public.ts.
 */
@Module({
  controllers: [AdminGeoController, PublicCoverageController],
  providers: [
    GeoAdminService,
    MarketAdminService,
    HierarchyAdminService,
    MarketReadiness,
    ServiceAreaQueries,
    MarketQueries,
    CityQueries,
    RegionQueries,
    GeoDirectory,
  ],
  exports: [
    ServiceAreaQueries,
    MarketQueries,
    CityQueries,
    RegionQueries,
    GeoDirectory,
    MarketReadiness,
  ],
})
export class GeoModule {}
