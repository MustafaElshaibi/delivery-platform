import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PricingRulesService } from './application/pricing-rules.service.js';
import { AdminPricingController } from './presentation/admin-pricing.controller.js';

/**
 * Pricing (Phase 4: T-PRICING-001…003, D-003a, D-011). Owns: pricing_rules, commission_rules.
 * Public contract: pricing.public.ts (money rules, rule resolution).
 */
@Module({
  imports: [IdentityModule, GeoModule, MerchantsModule],
  controllers: [AdminPricingController],
  providers: [PricingRulesService],
  exports: [PricingRulesService],
})
export class PricingModule {}
