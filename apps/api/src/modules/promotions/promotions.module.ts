import { Module } from '@nestjs/common';
import { CatalogModule } from '../catalog/catalog.module.js';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PublicStoreOffers } from './application/public-store-offers.service.js';
import { PromoCodesService } from './application/promo-codes.service.js';
import { StaffStoreOffersService } from './application/staff-store-offers.service.js';
import { StoreOffersService } from './application/store-offers.service.js';
import { AdminPromoCodesController } from './presentation/admin-promo-codes.controller.js';
import { AdminStoreOffersController } from './presentation/admin-store-offers.controller.js';
import {
  NearbyOffersController,
  PublicStoreOffersController,
} from './presentation/public-store-offers.controller.js';
import { MerchantOffersController } from './presentation/merchant-offers.controller.js';

/**
 * Offers and promo codes (ADR-0048, T-PROMO-001). Owns: promotions, promotion_products,
 * promotion_redemptions. It imports neither pricing nor ordering; they use promotions.public.ts.
 */
@Module({
  imports: [ConfigurationCoreModule, IdentityModule, GeoModule, MerchantsModule, CatalogModule],
  controllers: [
    MerchantOffersController,
    AdminPromoCodesController,
    AdminStoreOffersController,
    PublicStoreOffersController,
    NearbyOffersController,
  ],
  providers: [StoreOffersService, PromoCodesService, StaffStoreOffersService, PublicStoreOffers],
})
export class PromotionsModule {}
