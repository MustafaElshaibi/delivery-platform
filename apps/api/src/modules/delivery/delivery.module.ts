import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { CourierService } from './application/courier.service.js';
import { DeliveryCoreModule } from './delivery-core.module.js';
import {
  AdminCouriersController,
  CourierApplicationController,
  CourierSelfController,
} from './presentation/courier.controllers.js';

/**
 * Delivery (Phase 6: T-DELIVERY-*, D-008, D-009, D-014, D-022, D-023). Owns: courier_profiles,
 * courier_locations, courier_location_pings; deliveries and offers through DeliveryCoreModule.
 * Public contract: delivery.public.ts.
 */
@Module({
  imports: [IdentityModule, GeoModule, DeliveryCoreModule],
  controllers: [CourierApplicationController, CourierSelfController, AdminCouriersController],
  providers: [CourierService],
  exports: [CourierService],
})
export class DeliveryModule {}
