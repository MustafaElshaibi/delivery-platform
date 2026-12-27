import { Inject, Injectable, Logger } from '@nestjs/common';
import { APP_ENV } from '../../../config/config.module.js';
import type { AppEnv } from '../../../config/env.js';
import { CityQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import { osrmAdapter } from '../infrastructure/osrm.adapter.js';
import { photonAdapter } from '../infrastructure/photon.adapter.js';
import { testMapAdapter } from '../infrastructure/test-map.adapter.js';
import type {
  GeocodedPlace,
  GeocodeOptions,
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
import type { MapCapability, MapProviderId, MapProvidersValue } from '../domain/map-providers.js';
import { DESIGN_PLACEHOLDER, MAP_PROVIDERS } from '../domain/map-providers.js';
import { PolicyResolver } from './policy-resolver.js';

type Choice = MapProvidersValue[MapCapability];
type MapContext = { marketId?: string; cityId?: string };

/** How far outside a city's delivery areas its map is still the one to show. */
const NEAR_CITY_METERS = 50_000;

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

const DEFAULT_SEARCH: GeocodeOptions = { language: 'ar', limit: 5 };

/** A city's own policy goes before its market's, and that before the platform's; no provider is selected by default. */
@Injectable()
export class MapProviderResolver {
  private readonly logger = new Logger(MapProviderResolver.name);

  constructor(
    private readonly policies: PolicyResolver,
    @Inject(APP_ENV) private readonly env: AppEnv,
    private readonly cities: CityQueries,
    private readonly areas: ServiceAreaQueries,
  ) {}

  /** The city (and its market) whose maps are used around a point; empty far from every city. */
  async contextAt(point: MapPoint): Promise<MapContext> {
    const near = await this.areas.cityNear(point, NEAR_CITY_METERS);
    if (!near) return {};
    return { cityId: near.cityId, ...(near.marketId ? { marketId: near.marketId } : {}) };
  }

  /** The same for a city by id, active or not, so its map can be tried before it opens. */
  async contextOfCity(cityId: string): Promise<MapContext> {
    const marketId = (await this.cities.get(cityId))?.marketId;
    return { cityId, ...(marketId ? { marketId } : {}) };
  }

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
        urlTemplate: choice.urlTemplate.replaceAll(DESIGN_PLACEHOLDER, choice.design),
        vectorStyleUrl:
          choice.vectorStyleUrl?.replaceAll(DESIGN_PLACEHOLDER, choice.design) ?? null,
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

  /** Whether Operations switched a place search on; it may still not answer a request. */
  async searchEnabled(context: MapContext = {}): Promise<boolean> {
    const { enabled, provider } = await this.choice('geocoding', context);
    return enabled && provider !== null;
  }

  async presentation(context: MapContext = {}): Promise<MapOutcome<PresentationMetadata>> {
    const tiles = await this.tiles(context);
    if (tiles.status !== 'ok') return tiles;
    return { status: 'ok', value: { renderer: 'RASTER_TILES' }, credit: tiles.credit };
  }

  /**
   * Asks the chosen provider. A provider without an address in this environment, and one that
   * fails or answers nonsense, is `unavailable`: maps never break the screen that uses them. Only
   * the kind of failure is logged, never a place or a search term.
   */
  private async ask<T>(
    capability: MapCapability,
    context: MapContext,
    adapters: Partial<Record<MapProviderId, (() => Promise<T>) | null>>,
    useTest: () => T,
  ): Promise<MapOutcome<T>> {
    const choice = await this.choice(capability, context);
    const adapter = choice.provider ? adapters[choice.provider] : null;
    if (!choice.enabled || !choice.provider || !choice.attribution || !adapter) {
      return resolveMapChoice(
        capability,
        choice,
        this.env.MAPS_TEST_ADAPTER_ENABLED,
        this.env.NODE_ENV === 'production',
        useTest,
      );
    }
    try {
      const value = await adapter();
      return {
        status: 'ok',
        value,
        credit: {
          provider: choice.provider,
          attribution: choice.attribution,
          cacheTtlSeconds: choice.cacheTtlSeconds,
        },
      };
    } catch (error) {
      this.logger.warn(`${choice.provider} ${capability} failed: ${(error as Error).name}`);
      return { status: 'unavailable' };
    }
  }

  async geocode(
    query: string,
    options: GeocodeOptions = DEFAULT_SEARCH,
    context: MapContext = {},
  ): Promise<MapOutcome<readonly GeocodedPlace[]>> {
    const photon = this.env.MAPS_PHOTON_URL;
    return this.ask(
      'geocoding',
      context,
      { photon: photon ? () => photonAdapter.geocode(photon, query, options) : null },
      () => testMapAdapter.geocode(query),
    );
  }

  async reverseGeocode(
    point: MapPoint,
    language: 'ar' | 'en' = 'ar',
    context: MapContext = {},
  ): Promise<MapOutcome<GeocodedPlace | null>> {
    const photon = this.env.MAPS_PHOTON_URL;
    return this.ask<GeocodedPlace | null>(
      'reverseGeocoding',
      context,
      { photon: photon ? () => photonAdapter.reverseGeocode(photon, point, language) : null },
      () => testMapAdapter.reverseGeocode(point),
    );
  }

  async route(
    origin: MapPoint,
    destination: MapPoint,
    context: MapContext = {},
  ): Promise<MapOutcome<Route>> {
    const osrm = this.env.MAPS_OSRM_URL;
    return this.ask(
      'routing',
      context,
      { osrm: osrm ? () => osrmAdapter.route(osrm, origin, destination) : null },
      () => testMapAdapter.route(origin, destination),
    );
  }

  async estimate(
    origin: MapPoint,
    destination: MapPoint,
    context: MapContext = {},
  ): Promise<MapOutcome<TravelTime>> {
    const osrm = this.env.MAPS_OSRM_URL;
    return this.ask(
      'travelTime',
      context,
      { osrm: osrm ? () => osrmAdapter.estimate(osrm, origin, destination) : null },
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
    return { geocode: (query, options) => this.geocode(query, options, context) };
  }
  reverseGeocoder(context: MapContext = {}): ReverseGeocoder {
    return { reverseGeocode: (point, language) => this.reverseGeocode(point, language, context) };
  }
  router(context: MapContext = {}): Router {
    return { route: (origin, destination) => this.route(origin, destination, context) };
  }
  travelTimeEstimator(context: MapContext = {}): TravelTimeEstimator {
    return { estimate: (origin, destination) => this.estimate(origin, destination, context) };
  }
}
