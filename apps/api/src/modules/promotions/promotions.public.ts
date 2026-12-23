/** Public contract of the promotions module (AGENTS.md §2, ADR-0048). */
export {
  type AppliedDiscount,
  PromotionPricing,
  type PromotionQuery,
} from './application/promotion-pricing.service.js';
export { PromotionRedemptions } from './application/promotion-redemptions.service.js';
export { PromotionsCoreModule } from './promotions-core.module.js';
export { type FundedBy, isPromoRefusal, keptShare, type PromoNotice } from './domain/discount.js';
