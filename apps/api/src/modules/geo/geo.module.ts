import { Module } from '@nestjs/common';
import { GeoAdminService } from './application/geo-admin.service.js';
import { ServiceAreaQueries } from './geo.public.js';
import { AdminGeoController } from './presentation/admin-geo.controller.js';

/**
 * Geography (T-GEO-001). Owns: cities, service_areas (PostGIS in the `extensions` schema).
 * Public contract: ServiceAreaQueries in geo.public.ts.
 */
@Module({
  controllers: [AdminGeoController],
  providers: [GeoAdminService, ServiceAreaQueries],
  exports: [ServiceAreaQueries],
})
export class GeoModule {}
