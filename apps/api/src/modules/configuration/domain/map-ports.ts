import type { RoadDistance } from '../../../common/geo/distance.js';
export { straightLineDistance, verifiedRoadMeters } from '../../../common/geo/distance.js';
export type {
  StraightLineDistance,
  RoadDistance,
  VerifiedRoadDistance,
} from '../../../common/geo/distance.js';

/** Provider-neutral map contracts (D-020). No provider I/O or framework dependency. */
export interface MapPoint {
  lat: number;
  lng: number;
}

export interface MapCredit {
  provider: string;
  attribution: string;
  /** Null means that provider results must not be cached. */
  cacheTtlSeconds: number | null;
}

export type MapOutcome<T> =
  | { status: 'ok'; value: T; credit: MapCredit }
  | { status: 'not_configured' | 'unavailable' | 'unsupported' };

export interface TileMetadata {
  urlTemplate: string;
  /** The zooms the source has and the area it covers; null = not stated. */
  minZoom: number | null;
  maxZoom: number | null;
  bounds: { west: number; south: number; east: number; north: number } | null;
}
export interface PresentationMetadata {
  renderer: 'RASTER_TILES';
}
export interface GeocodedPlace {
  point: MapPoint;
  label: string;
}
export interface Route {
  distance: RoadDistance;
  durationSeconds: number;
}
export interface TravelTime {
  durationSeconds: number;
}

export interface TileSource {
  getTiles(): Promise<MapOutcome<TileMetadata>>;
}
/** Client presentation choice; currently derived from the selected raster tile source. */
export interface MapPresentation {
  getPresentation(): Promise<MapOutcome<PresentationMetadata>>;
}
export interface Geocoder {
  geocode(query: string): Promise<MapOutcome<readonly GeocodedPlace[]>>;
}
export interface ReverseGeocoder {
  reverseGeocode(point: MapPoint): Promise<MapOutcome<GeocodedPlace | null>>;
}
export interface Router {
  route(origin: MapPoint, destination: MapPoint): Promise<MapOutcome<Route>>;
}
export interface TravelTimeEstimator {
  estimate(origin: MapPoint, destination: MapPoint): Promise<MapOutcome<TravelTime>>;
}
