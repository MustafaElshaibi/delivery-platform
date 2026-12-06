import { Module } from '@nestjs/common';
import { ConfigurationCoreModule } from '../configuration/configuration-core.module.js';
import { DeliveryCoreModule } from '../delivery/delivery-core.module.js';
import { GeoModule } from '../geo/geo.module.js';
import { RetentionService } from './application/retention.service.js';
import { retentionSettingsProvider } from './application/retention.settings.js';

/**
 * Retention runs, shared by the API (dry runs) and the worker (the nightly job). Owns:
 * retention_holds, retention_runs. Modules with purge targets are imported here so their targets
 * are registered in both processes.
 */
@Module({
  imports: [ConfigurationCoreModule, GeoModule, DeliveryCoreModule],
  providers: [RetentionService, retentionSettingsProvider],
  exports: [RetentionService],
})
export class RetentionCoreModule {}
