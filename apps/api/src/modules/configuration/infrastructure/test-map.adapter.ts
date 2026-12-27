import type {
  GeocodedPlace,
  MapPoint,
  RoadDistance,
  Route,
  TravelTime,
} from '../domain/map-ports.js';

/** Synthetic data only. Never enable outside local development or tests. */
export const testMapAdapter = {
  geocode(query: string): readonly GeocodedPlace[] {
    return [
      {
        point: { lat: 12.7797, lng: 45.0367 },
        label: `Test: ${query}`,
        detail: null,
        kind: 'PLACE',
      },
    ];
  },
  reverseGeocode(point: MapPoint): GeocodedPlace {
    return { point, label: 'Test location', detail: null, kind: 'PLACE' };
  },
  route(_origin: MapPoint, _destination: MapPoint): Route {
    const distance: RoadDistance = {
      kind: 'ROAD',
      meters: 1000,
      provider: 'test',
      verification: { status: 'UNVERIFIED', marketId: null, checkedAt: null },
    };
    return { distance, durationSeconds: 120, polyline: '', steps: [] };
  },
  estimate(_origin: MapPoint, _destination: MapPoint): TravelTime {
    return { durationSeconds: 120 };
  },
};
