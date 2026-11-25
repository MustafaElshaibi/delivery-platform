import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CartService } from './application/cart.service.js';
import { CheckoutService } from './application/checkout.service.js';
import { OrderService } from './application/order.service.js';
import { CartController } from './presentation/cart.controller.js';
import { OrdersController } from './presentation/orders.controller.js';

/**
 * Ordering (Phase 4: T-CART-001, T-ORDER-*). Owns: carts, cart_items, orders, order_items,
 * order_item_options, order_status_history.
 * Uses pricing for quotes, catalog for selections, customers for address snapshots and
 * inventory for reservations, always through their public contracts.
 */
@Module({
  imports: [
    IdentityModule,
    CustomersModule,
    CatalogModule,
    MerchantsModule,
    InventoryModule,
    PricingModule,
    PaymentsModule,
  ],
  controllers: [CartController, OrdersController],
  providers: [CartService, CheckoutService, OrderService],
})
export class OrderingModule {}
