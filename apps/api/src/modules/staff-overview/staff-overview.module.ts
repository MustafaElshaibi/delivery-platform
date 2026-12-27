import { Module } from '@nestjs/common';
import { DeliveryQueriesModule } from '../delivery/delivery.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { StaffOverviewService } from './application/staff-overview.service.js';
import { StaffOverviewController } from './presentation/staff-overview.controller.js';

/**
 * The staff overview (T-WEB-018). Owns no table: other modules register their counts in
 * platform/staff-work, and orders, couriers and markets are read through public contracts.
 */
@Module({
  imports: [IdentityModule, GeoModule, OrderingQueriesModule, DeliveryQueriesModule],
  controllers: [StaffOverviewController],
  providers: [StaffOverviewService],
})
export class StaffOverviewModule {}
