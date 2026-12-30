import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { Module, type OnModuleInit } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { InventoryModule } from '../inventory/inventory.module.js';
import { LedgerModule } from '../ledger/ledger.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { StoreDeliveryFeeModule, StoreDeliveryFeeRegistry } from '../merchants/merchants.public.js';
import { PaymentsModule } from '../payments/payments.module.js';
import { PromotionsCoreModule } from '../promotions/promotions.public.js';
import { StoreDebtCoreModule } from '../store-debt/store-debt.public.js';
import { CommissionInspectionService } from './application/commission-inspection.service.js';
import { PricingRulesService } from './application/pricing-rules.service.js';
import { QuoteService } from './application/quote.service.js';
import { AdminPricingController } from './presentation/admin-pricing.controller.js';

/**
 * Pricing (Phase 4: T-PRICING-001…003, D-003a, D-011). Owns: pricing_rules, commission_rules, price_quotes.
 * Public contract: pricing.public.ts (money rules, rule resolution).
 */
@Module({
  imports: [
    ConfigurationCoreModule,
    IdentityModule,
    GeoModule,
    MerchantsModule,
    StoreDeliveryFeeModule,
    CatalogModule,
    InventoryModule,
    PaymentsModule,
    LedgerModule,
    PromotionsCoreModule,
    StoreDebtCoreModule,
  ],
  controllers: [AdminPricingController],
  providers: [PricingRulesService, QuoteService, CommissionInspectionService],
  exports: [PricingRulesService, QuoteService],
})
export class PricingModule implements OnModuleInit {
  constructor(
    private readonly storeFees: StoreDeliveryFeeRegistry,
    private readonly rules: PricingRulesService,
  ) {}

  onModuleInit(): void {
    this.storeFees.register(this.rules);
  }
}
