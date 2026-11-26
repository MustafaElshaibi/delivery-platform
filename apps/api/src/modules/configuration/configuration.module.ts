import { Module } from '@nestjs/common';
import { DeliveryCoreModule } from '../delivery/delivery-core.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { MerchantsModule } from '../merchants/merchants.module.js';
import { PolicyAdminService } from './application/policy-admin.service.js';
import { ConfigurationCoreModule } from './configuration-core.module.js';
import { AdminPoliciesController } from './presentation/admin-policies.controller.js';

/**
 * Business policies managed from the Admin Dashboard (DC-001, ADR-0012). Owns: policy_revisions.
 * Public contract: configuration.public.ts.
 */
@Module({
  imports: [
    IdentityModule,
    GeoModule,
    MerchantsModule,
    DeliveryCoreModule,
    ConfigurationCoreModule,
  ],
  controllers: [AdminPoliciesController],
  providers: [PolicyAdminService],
})
export class ConfigurationModule {}
