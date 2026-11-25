import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { CustomersModule } from '../customers/customers.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { CartService } from './application/cart.service.js';
import { CheckoutService } from './application/checkout.service.js';
import { CartController } from './presentation/cart.controller.js';

/**
 * Ordering (Phase 4: T-CART-001, T-ORDER-*). Owns: carts, cart_items (orders follow).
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
  ],
  controllers: [CartController],
  providers: [CartService, CheckoutService],
})
export class OrderingModule {}
