import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { OrderingQueriesModule } from '../ordering/ordering.public.js';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { IdentityQueriesModule } from '../identity/identity-queries.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { LivePublisherModule } from '../realtime/realtime.public.js';
import { StoreDebtCoreModule } from '../store-debt/store-debt.public.js';
import { AdditionRates } from './application/addition-rates.js';
import { CashExposureService } from './application/cash-exposure.service.js';
import { CashReconciliationService } from './application/cash-reconciliation.service.js';
import { CourierContactService } from './application/courier-contact.service.js';
import { DeliveryPinService } from './application/delivery-pin.service.js';
import { DeliveryService } from './application/delivery.service.js';
import { DispatchService } from './application/dispatch.service.js';
import { FulfilmentRegistry } from './application/fulfilment-port.js';
import { PayoutResolver } from './application/payout-resolver.js';
import { RouteService } from './application/route.service.js';
import { StoreCouriers } from './application/store-couriers.js';
import { TrackingService } from './application/tracking.service.js';
import { DeliveryMessageRetention } from './infrastructure/delivery-message-retention.js';
import { LatestPositionRetention } from './infrastructure/latest-position-retention.js';
import { LocationPingRetention } from './infrastructure/location-ping-retention.js';

/**
 * Delivery services without HTTP controllers, shared by the API and the worker. Owns: deliveries,
 * delivery_assignments, delivery_offers, delivery_status_history, courier_payout_rules, delivery_confirmations,
 * delivery_messages (and purges courier_location_pings and unneeded courier_locations).
 */
@Module({
  imports: [
    IdentityQueriesModule,
    InventoryModule,
    PaymentsModule,
    OrderingQueriesModule,
    MerchantsModule,
    ConfigurationCoreModule,
    GeoModule,
    LivePublisherModule,
    StoreDebtCoreModule,
  ],
  providers: [
    DeliveryService,
    DispatchService,
    FulfilmentRegistry,
    PayoutResolver,
    AdditionRates,
    CashReconciliationService,
    DeliveryPinService,
    CourierContactService,
    CashExposureService,
    StoreCouriers,
    TrackingService,
    RouteService,
    // Register the purges with retention (T-OPS-006).
    DeliveryMessageRetention,
    LocationPingRetention,
    LatestPositionRetention,
  ],
  exports: [
    DeliveryService,
    DispatchService,
    FulfilmentRegistry,
    PayoutResolver,
    AdditionRates,
    CashReconciliationService,
    DeliveryPinService,
    CourierContactService,
    CashExposureService,
    StoreCouriers,
    TrackingService,
    RouteService,
  ],
})
export class DeliveryCoreModule {}
