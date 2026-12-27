/** Longitude first, like GeoJSON. */
export type Position = [number, number];
export type Bounds = [west: number, south: number, east: number, north: number];
export type MapLocale = 'ar' | 'en';
export type MapTheme = 'light' | 'dark';

/** The answer of `GET /maps/tiles` as far as a map needs it. */
export interface MapTiles {
  enabled: boolean;
  urlTemplate: string | null;
  styledUrlTemplate: string | null;
  vectorStyleUrl: string | null;
  attribution: string | null;
  minZoom: number | null;
  maxZoom: number | null;
  bounds: { west: number; south: number; east: number; north: number } | null;
}

/** What a shape means. The names are ours; the colours are in `palette.ts`. */
export type AreaTone = 'zone' | 'served' | 'inactive' | 'selected' | 'neighbour';

export interface MapArea {
  id: string;
  name: string;
  tone: AreaTone;
  /** GeoJSON Polygon or MultiPolygon. */
  boundary: BoundaryGeometry;
}

export interface BoundaryGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: unknown[];
}

export type PinShape = 'courier' | 'store' | 'customer';
export type PinTone =
  'free' | 'offered' | 'busy' | 'stale' | 'store' | 'paused' | 'customer' | 'alert';
export type PinIcon =
  | 'scooter'
  | 'car'
  | 'bicycle'
  | 'walk'
  | 'restaurant'
  | 'grocery'
  | 'pharmacy'
  | 'shop'
  | 'home'
  | 'check';

export interface MapPin {
  id: string;
  shape: PinShape;
  icon: PinIcon;
  tone: PinTone;
  at: Position;
  label?: string;
  selected?: boolean;
}

export interface MapRoute {
  line: Position[];
  /** `straight`: no road route is known; drawn dashed so nobody takes it for one. */
  kind: 'road' | 'straight';
}

export interface MapReach {
  at: Position;
  radiusMeters: number;
}

export interface MapContent {
  areas?: MapArea[];
  pins?: MapPin[];
  route?: MapRoute | null;
  reach?: MapReach | null;
}
