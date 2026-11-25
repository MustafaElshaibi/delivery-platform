import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { CourierDeliveryService } from './application/courier-delivery.service.js';
import { CourierWorkService } from './application/courier-work.service.js';
import { CourierService } from './application/courier.service.js';
import { IncidentService } from './application/incident.service.js';
import { DeliveryCoreModule } from './delivery-core.module.js';
import {
  AdminCouriersController,
  CourierApplicationController,
  CourierSelfController,
} from './presentation/courier.controllers.js';
import { CourierDeliveriesController } from './presentation/courier-deliveries.controller.js';
import { CourierOffersController } from './presentation/courier-offers.controller.js';
import {
  AdminDeliveriesController,
  MerchantReturnsController,
} from './presentation/incidents.controller.js';

/**
 * Delivery (Phase 6: T-DELIVERY-*, D-008, D-009, D-014, D-022, D-023). Owns: courier_profiles,
 * courier_locations, courier_location_pings; deliveries and offers through DeliveryCoreModule.
 * Public contract: delivery.public.ts.
 */
@Module({
  imports: [
    IdentityModule,
    GeoModule,
    MerchantsModule,
    InventoryModule,
    PaymentsModule,
    DeliveryCoreModule,
  ],
  controllers: [
    CourierApplicationController,
    CourierSelfController,
    AdminCouriersController,
    CourierOffersController,
    CourierDeliveriesController,
    AdminDeliveriesController,
    MerchantReturnsController,
  ],
  providers: [CourierService, CourierWorkService, CourierDeliveryService, IncidentService],
  exports: [CourierService],
})
export class DeliveryModule {}
