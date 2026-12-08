import { Module } from '@nestjs/common';
import { GeoModule } from '../geo/geo.module.js';
import { PolicyResolver } from './application/policy-resolver.js';
import { MapProviderResolver } from './application/map-provider-resolver.js';

/**
 * Policy resolution without HTTP controllers (ADR-0012), shared by the API and the worker.
 * Owns: policy_revisions (read side).
 */
@Module({
  imports: [GeoModule],
  providers: [PolicyResolver, MapProviderResolver],
  exports: [PolicyResolver, MapProviderResolver],
})
export class ConfigurationCoreModule {}
