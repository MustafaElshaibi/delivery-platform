import { Inject, Injectable } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { testMapAdapter } from '../infrastructure/test-map.adapter.js';
import type {
  GeocodedPlace,
  Geocoder,
  MapCredit,
  MapOutcome,
  MapPoint,
  MapPresentation,
  PresentationMetadata,
  ReverseGeocoder,
  Route,
  Router,
  TileMetadata,
  TileSource,
  TravelTime,
  TravelTimeEstimator,
} from '../domain/map-ports.js';
import type { MapCapability, MapProvidersValue } from '../domain/map-providers.js';
import { MAP_PROVIDERS } from '../domain/map-providers.js';
import { PolicyResolver } from './policy-resolver.js';

type Choice = MapProvidersValue[MapCapability];
type MapContext = { marketId?: string };

/** Deliberate no-provider outcome. */
export const nullMapAdapter = {
  result<T>(): MapOutcome<T> {
    return { status: 'not_configured' };
  },
};

/** Pure selection boundary; exported so policy and safety rules can be tested without a database. */
export function resolveMapChoice<T>(
  capability: MapCapability,
  choice: Choice,
  testEnabled: boolean,
  production: boolean,
  useTest: () => T,
): MapOutcome<T> {
  if (!choice.enabled || !choice.provider) return nullMapAdapter.result();
  if (!MAP_PROVIDERS[choice.provider].capabilities.includes(capability)) {
    return { status: 'unsupported' };
  }
  if (choice.provider !== 'test') return { status: 'unavailable' };
  if (production || !testEnabled) return { status: 'unavailable' };
  if (!choice.attribution) return { status: 'unavailable' };
  const credit: MapCredit = {
    provider: choice.provider,
    attribution: choice.attribution,
    cacheTtlSeconds: choice.cacheTtlSeconds,
  };
  return { status: 'ok', value: useTest(), credit };
}

/** Effective market policy overrides platform policy; no provider is selected by default. */
@Injectable()
export class MapProviderResolver {
  constructor(
    private readonly policies: PolicyResolver,
    @Inject(APP_ENV) private readonly env: AppEnv,
  ) {}

  private async choice<K extends MapCapability>(
    capability: K,
    context: MapContext,
  ): Promise<MapProvidersValue[K]> {
    const value = await this.policies.require('maps.providers', context);
    return value[capability];
  }

  async tiles(context: MapContext = {}): Promise<MapOutcome<TileMetadata>> {
    const choice = await this.choice('tiles', context);
    if (!choice.enabled || !choice.provider) return nullMapAdapter.result();
    if (!MAP_PROVIDERS[choice.provider].capabilities.includes('tiles'))
      return { status: 'unsupported' };
    if (!choice.attribution || !choice.urlTemplate) return { status: 'unavailable' };
    if (
      choice.provider === 'test' &&
      (this.env.NODE_ENV === 'production' || !this.env.MAPS_TEST_ADAPTER_ENABLED)
    ) {
      return { status: 'unavailable' };
    }
    return {
      status: 'ok',
      value: {
        urlTemplate: choice.urlTemplate,
        minZoom: choice.minZoom,
        maxZoom: choice.maxZoom,
        bounds: choice.bounds,
      },
      credit: {
        provider: choice.provider,
        attribution: choice.attribution,
        cacheTtlSeconds: choice.cacheTtlSeconds,
      },
    };
  }

  async presentation(context: MapContext = {}): Promise<MapOutcome<PresentationMetadata>> {
    const tiles = await this.tiles(context);
    if (tiles.status !== 'ok') return tiles;
    return { status: 'ok', value: { renderer: 'RASTER_TILES' }, credit: tiles.credit };
  }

  async geocode(
    query: string,
    context: MapContext = {},
  ): Promise<MapOutcome<readonly GeocodedPlace[]>> {
    return resolveMapChoice(
      'geocoding',
      await this.choice('geocoding', context),
      this.env.MAPS_TEST_ADAPTER_ENABLED,
      this.env.NODE_ENV === 'production',
      () => testMapAdapter.geocode(query),
    );
  }

  async reverseGeocode(
    point: MapPoint,
    context: MapContext = {},
  ): Promise<MapOutcome<GeocodedPlace | null>> {
    return resolveMapChoice(
      'reverseGeocoding',
      await this.choice('reverseGeocoding', context),
      this.env.MAPS_TEST_ADAPTER_ENABLED,
      this.env.NODE_ENV === 'production',
      () => testMapAdapter.reverseGeocode(point),
    );
  }

  async route(
    origin: MapPoint,
    destination: MapPoint,
    context: MapContext = {},
  ): Promise<MapOutcome<Route>> {
    return resolveMapChoice(
      'routing',
      await this.choice('routing', context),
      this.env.MAPS_TEST_ADAPTER_ENABLED,
      this.env.NODE_ENV === 'production',
      () => testMapAdapter.route(origin, destination),
    );
  }

  async estimate(
    origin: MapPoint,
    destination: MapPoint,
    context: MapContext = {},
  ): Promise<MapOutcome<TravelTime>> {
    return resolveMapChoice(
      'travelTime',
      await this.choice('travelTime', context),
      this.env.MAPS_TEST_ADAPTER_ENABLED,
      this.env.NODE_ENV === 'production',
      () => testMapAdapter.estimate(origin, destination),
    );
  }

  /** Per-capability ports for consumers that only need one operation. */
  tileSource(context: MapContext = {}): TileSource {
    return { getTiles: () => this.tiles(context) };
  }
  mapPresentation(context: MapContext = {}): MapPresentation {
    return { getPresentation: () => this.presentation(context) };
  }
  geocoder(context: MapContext = {}): Geocoder {
    return { geocode: (query) => this.geocode(query, context) };
  }
  reverseGeocoder(context: MapContext = {}): ReverseGeocoder {
    return { reverseGeocode: (point) => this.reverseGeocode(point, context) };
  }
  router(context: MapContext = {}): Router {
    return { route: (origin, destination) => this.route(origin, destination, context) };
  }
  travelTimeEstimator(context: MapContext = {}): TravelTimeEstimator {
    return { estimate: (origin, destination) => this.estimate(origin, destination, context) };
  }
}
