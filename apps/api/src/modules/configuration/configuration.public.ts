/** Public contract of the configuration module (AGENTS.md §2). */
export { PolicyResolver, type ResolvedPolicy } from './application/policy-resolver.js';
export { ConfigurationCoreModule } from './configuration-core.module.js';
export { MapProviderResolver } from './application/map-provider-resolver.js';
export type {
  TileSource,
  MapPresentation,
  Geocoder,
  ReverseGeocoder,
  Router,
  TravelTimeEstimator,
  MapOutcome,
  MapPoint,
  Route,
  RouteStep,
  StraightLineDistance,
  RoadDistance,
  VerifiedRoadDistance,
} from './domain/map-ports.js';
export type {
  PolicyContext,
  PolicyKey,
  PolicyScope,
  PolicyValue,
} from './domain/policy-registry.js';
export { checkedValue, POLICIES } from './domain/policy-registry.js';
