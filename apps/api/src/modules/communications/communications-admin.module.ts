import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { CommunicationsAdminService } from './application/communications-admin.service.js';
import { DeliveryReceiptsService } from './application/delivery-receipts.service.js';
import { VerificationReadinessCheck } from './application/verification-readiness.check.js';
import { CommunicationsModule } from './communications.module.js';
import { AdminCommunicationsController } from './presentation/admin-communications.controller.js';
import { DeliveryReceiptsController } from './presentation/delivery-receipts.controller.js';

/**
 * API-side administration of providers and their delivery receipts; the worker imports only
 * CommunicationsModule.
 */
@Module({
  imports: [CommunicationsModule, IdentityModule, GeoModule],
  controllers: [AdminCommunicationsController, DeliveryReceiptsController],
  providers: [CommunicationsAdminService, DeliveryReceiptsService, VerificationReadinessCheck],
})
export class CommunicationsAdminModule {}
