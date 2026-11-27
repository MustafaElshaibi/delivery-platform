import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { DeliveryService } from './application/delivery.service.js';
import { DispatchService } from './application/dispatch.service.js';
import { FulfilmentRegistry } from './application/fulfilment-port.js';
import { PayoutResolver } from './application/payout-resolver.js';

/**
 * Delivery services without HTTP controllers, shared by the API and the worker. Owns: deliveries,
 * delivery_assignments, delivery_offers, delivery_status_history, courier_payout_rules.
 */
@Module({
  imports: [InventoryModule, PaymentsModule, MerchantsModule, ConfigurationCoreModule],
  providers: [DeliveryService, DispatchService, FulfilmentRegistry, PayoutResolver],
  exports: [DeliveryService, DispatchService, FulfilmentRegistry, PayoutResolver],
})
export class DeliveryCoreModule {}
