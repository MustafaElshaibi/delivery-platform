/** Public contract of the configuration module (AGENTS.md §2). */
export { PolicyResolver, type ResolvedPolicy } from './application/policy-resolver.js';
export { ConfigurationCoreModule } from './configuration-core.module.js';
export type {
  PolicyContext,
  PolicyKey,
  PolicyScope,
  PolicyValue,
} from './domain/policy-registry.js';
