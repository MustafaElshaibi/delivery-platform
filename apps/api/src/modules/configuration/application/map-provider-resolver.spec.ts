import {
  straightLineDistance,
  verifiedRoadMeters,
  type RoadDistance,
  type VerifiedRoadDistance,
} from '../domain/map-ports.js';
import { NO_MAP_PROVIDERS, type MapProvidersValue } from '../domain/map-providers.js';
import { resolveMapChoice } from './map-provider-resolver.js';
import { MapProviderResolver } from './map-provider-resolver.js';
import type { PolicyResolver } from './policy-resolver.js';
import type { CityQueries, ServiceAreaQueries } from '../../geo/geo.public.js';
import type { AppEnv } from '../../../config/env.js';

const choice = (provider: MapProvidersValue['routing']['provider']) => ({
  provider,
  enabled: true,
  attribution: 'Licensed map data',
  cacheTtlSeconds: null,
});

describe('map provider resolution (D-020)', () => {
  it('returns not_configured independently for disabled capabilities', () => {
    for (const capability of [
      'geocoding',
      'reverseGeocoding',
      'routing',
      'travelTime',
      'tiles',
    ] as const) {
      expect(
        resolveMapChoice(capability, NO_MAP_PROVIDERS[capability], true, false, () => 1),
      ).toEqual({ status: 'not_configured' });
    }
  });

  it('selects only the test adapter when enabled and carries policy attribution', () => {
    expect(resolveMapChoice('routing', choice('test'), true, false, () => 42)).toEqual({
      status: 'ok',
      value: 42,
      credit: { provider: 'test', attribution: 'Licensed map data', cacheTtlSeconds: null },
    });
    expect(resolveMapChoice('geocoding', choice('google'), true, false, () => 1)).toEqual({
      status: 'unavailable',
    });
    expect(resolveMapChoice('routing', choice('test'), false, false, () => 1)).toEqual({
      status: 'unavailable',
    });
    expect(resolveMapChoice('routing', choice('test'), true, true, () => 1)).toEqual({
      status: 'unavailable',
    });
    expect(resolveMapChoice('geocoding', choice('osrm'), true, false, () => 1)).toEqual({
      status: 'unsupported',
    });
  });

  it('resolves each capability from the effective policy and propagates its own credit', async () => {
    const policy: MapProvidersValue = {
      tiles: {
        ...choice('test'),
        urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
        vectorStyleUrl: null,
        design: 'wassel',
        minZoom: null,
        maxZoom: null,
        bounds: null,
      },
      geocoding: { ...choice('test'), attribution: 'Geocode credit' },
      reverseGeocoding: { ...choice('test'), attribution: 'Reverse credit' },
      routing: { ...choice('test'), attribution: 'Route credit' },
      travelTime: { ...choice('test'), attribution: 'Time credit' },
    };
    const contexts: object[] = [];
    const policies = {
      require: async (_key: string, context: object) => {
        contexts.push(context);
        return policy;
      },
    } as unknown as PolicyResolver;
    const env = { NODE_ENV: 'test', MAPS_TEST_ADAPTER_ENABLED: true } as AppEnv;
    const maps = new MapProviderResolver(
      policies,
      env,
      {} as CityQueries,
      {} as ServiceAreaQueries,
    );
    const context = { marketId: 'market-1' };
    const point = { lat: 12.78, lng: 45.03 };
    expect(await maps.tileSource(context).getTiles()).toMatchObject({
      status: 'ok',
      credit: { attribution: 'Licensed map data' },
    });
    expect(await maps.mapPresentation(context).getPresentation()).toMatchObject({
      status: 'ok',
      value: { renderer: 'RASTER_TILES' },
      credit: { attribution: 'Licensed map data' },
    });
    expect(await maps.geocoder(context).geocode('Aden')).toMatchObject({
      status: 'ok',
      credit: { attribution: 'Geocode credit' },
    });
    expect(await maps.reverseGeocoder(context).reverseGeocode(point)).toMatchObject({
      status: 'ok',
      credit: { attribution: 'Reverse credit' },
    });
    expect(await maps.router(context).route(point, point)).toMatchObject({
      status: 'ok',
      value: { distance: { kind: 'ROAD', verification: { status: 'UNVERIFIED' } } },
      credit: { attribution: 'Route credit' },
    });
    expect(await maps.travelTimeEstimator(context).estimate(point, point)).toMatchObject({
      status: 'ok',
      credit: { attribution: 'Time credit' },
    });
    expect(contexts).toEqual(Array(6).fill(context));
  });

  it('keeps straight-line distance out of verified road pricing', () => {
    const approximate = straightLineDistance(1000);
    expect(approximate).toEqual({ kind: 'STRAIGHT_LINE', meters: 1000, approximate: true });
    // @ts-expect-error An approximate measurement cannot satisfy the verified-road contract.
    const invalid: VerifiedRoadDistance = approximate;
    expect(invalid.kind).toBe('STRAIGHT_LINE');
    const verified: VerifiedRoadDistance = {
      kind: 'ROAD',
      meters: 1200,
      provider: 'evaluated-provider',
      verification: { status: 'VERIFIED', marketId: 'market-1', checkedAt: '2026-12-09T00:00:00Z' },
    };
    expect(verifiedRoadMeters(verified, 'market-1')).toBe(1200);
    expect(() => verifiedRoadMeters(verified, 'market-2')).toThrow(/not verified/);
    const unverifiedRoute: RoadDistance = {
      ...verified,
      verification: { status: 'UNVERIFIED', marketId: 'market-1', checkedAt: null },
    };
    // @ts-expect-error An unverified route cannot be priced as verified road distance.
    const unverified: VerifiedRoadDistance = unverifiedRoute;
    expect(() => verifiedRoadMeters(unverified, 'market-1')).toThrow(/not verified/);
  });
});
