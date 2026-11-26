import { Module } from '@nestjs/common';
import { PolicyResolver } from './application/policy-resolver.js';

/**
 * Policy resolution without HTTP controllers (ADR-0012), shared by the API and the worker.
 * Owns: policy_revisions (read side).
 */
@Module({
  providers: [PolicyResolver],
  exports: [PolicyResolver],
})
export class ConfigurationCoreModule {}
