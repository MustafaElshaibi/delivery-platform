import { Module } from '@nestjs/common';
import { IdentityModule } from '../identity/identity.module.js';
import { RetentionHoldService } from './application/retention-hold.service.js';
import { AdminRetentionController } from './presentation/admin-retention.controller.js';
import { RetentionCoreModule } from './retention-core.module.js';

/** The admin Data Retention API (T-OPS-006). */
@Module({
  imports: [IdentityModule, RetentionCoreModule],
  controllers: [AdminRetentionController],
  providers: [RetentionHoldService],
})
export class RetentionModule {}
