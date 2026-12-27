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
  /** May hold `{style}`; see MAP_STYLES. */
  urlTemplate: string;
  vectorStyleUrl: string | null;
  /** The zooms the source has and the area it covers; null = not stated. */
  minZoom: number | null;
  maxZoom: number | null;
  bounds: { west: number; south: number; east: number; north: number } | null;
}
export interface PresentationMetadata {
  renderer: 'RASTER_TILES';
}
export type PlaceKind = 'PLACE' | 'STREET' | 'AREA';
export interface GeocodedPlace {
  point: MapPoint;
  label: string;
  /** What is around it (street, neighbourhood, city), or null. */
  detail: string | null;
  kind: PlaceKind;
}
export interface GeocodeOptions {
  language: 'ar' | 'en';
  limit: number;
  /** Results near this point come first. */
  near?: MapPoint;
  /** Only results inside this box. */
  within?: TileMetadata['bounds'];
}
/** One instruction: what to do at `at`, then how far and how long to the next one. */
export interface RouteStep {
  /** OSRM's words (`turn`, `roundabout`, `arrive` …); clients word them in their language. */
  maneuver: string;
  /** `left`, `slight right`, `uturn` …, or null. */
  modifier: string | null;
  street: string | null;
  at: MapPoint;
  meters: number;
  seconds: number;
}
export interface Route {
  distance: RoadDistance;
  /** For a car without traffic. */
  durationSeconds: number;
  /** The road line as an encoded polyline, precision 5. */
  polyline: string;
  steps: readonly RouteStep[];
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
  geocode(query: string, options?: GeocodeOptions): Promise<MapOutcome<readonly GeocodedPlace[]>>;
}
export interface ReverseGeocoder {
  reverseGeocode(
    point: MapPoint,
    language?: 'ar' | 'en',
  ): Promise<MapOutcome<GeocodedPlace | null>>;
}
export interface Router {
  route(origin: MapPoint, destination: MapPoint): Promise<MapOutcome<Route>>;
}
export interface TravelTimeEstimator {
  estimate(origin: MapPoint, destination: MapPoint): Promise<MapOutcome<TravelTime>>;
}
