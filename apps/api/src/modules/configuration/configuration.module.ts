import { Module } from '@nestjs/common';
import { DeliveryCoreModule } from '../delivery/delivery-core.module.js';
import { FilesModule } from '../files/files.public.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PricingModule } from '../pricing/pricing.module.js';
import { MarketReadinessChecks } from './application/market-readiness.checks.js';
import { PolicyAdminService } from './application/policy-admin.service.js';
import { ConfigurationCoreModule } from './configuration-core.module.js';
import { AdminPoliciesController } from './presentation/admin-policies.controller.js';
import { BrandingController } from './presentation/branding.controller.js';
import {
  AdminMapsController,
  MapPlacesController,
  MapTilesController,
} from './presentation/maps.controller.js';

/**
 * Business policies managed from the Admin Dashboard (DC-001, ADR-0012). Owns: policy_revisions.
 * Also registers the commercial and financial market-activation checks with geo (D-004).
 * Public contract: configuration.public.ts.
 */
@Module({
  imports: [
    IdentityModule,
    GeoModule,
    MerchantsModule,
    DeliveryCoreModule,
    ConfigurationCoreModule,
    PricingModule,
    FilesModule,
  ],
  controllers: [
    AdminPoliciesController,
    BrandingController,
    MapTilesController,
    MapPlacesController,
    AdminMapsController,
  ],
  providers: [PolicyAdminService, MarketReadinessChecks],
})
export class ConfigurationModule {}
