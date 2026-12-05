import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { IdentityModule } from '../identity/identity.module.js';
import { CommunicationsAdminService } from './application/communications-admin.service.js';
import { VerificationReadinessCheck } from './application/verification-readiness.check.js';
import { CommunicationsModule } from './communications.module.js';
import { AdminCommunicationsController } from './presentation/admin-communications.controller.js';

/** API-side administration of providers; the worker imports only CommunicationsModule. */
@Module({
  imports: [CommunicationsModule, IdentityModule, GeoModule],
  controllers: [AdminCommunicationsController],
  providers: [CommunicationsAdminService, VerificationReadinessCheck],
})
export class CommunicationsAdminModule {}
