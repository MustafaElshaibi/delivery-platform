import { Module } from '@nestjs/common';
import { PromotionPricing } from './application/promotion-pricing.service.js';
import { PromotionRedemptions } from './application/promotion-redemptions.service.js';

/**
 * What pricing and ordering need of promotions: choosing a discount and reserving, spending and
 * releasing its budget. No controllers, so the worker can import it.
 */
@Module({
  providers: [PromotionPricing, PromotionRedemptions],
  exports: [PromotionPricing, PromotionRedemptions],
})
export class PromotionsCoreModule {}
