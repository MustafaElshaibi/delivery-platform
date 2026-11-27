/**
 * Helpers for pasting service-area boundaries. The API validates the geometry fully (structure
 * and PostGIS validity); this only unwraps what common tools produce (geojson.io exports a
 * FeatureCollection) and draws an outline so mistakes such as swapped coordinates are visible
 * without a map provider (D-020).
 */

export interface BoundaryGeometry {
  type: 'Polygon' | 'MultiPolygon';
  coordinates: unknown[];
}

/** What is wrong with a pasted boundary; the screen words it in the reader's language. */
export type BoundaryProblem =
  | { code: 'NOT_JSON' }
  | { code: 'NOT_OBJECT' }
  | { code: 'FEATURE_COUNT'; count: number }
  | { code: 'NOT_POLYGON' };

export type ExtractResult =
  { ok: true; geometry: BoundaryGeometry } | { ok: false; problem: BoundaryProblem };

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function asGeometry(value: unknown): BoundaryGeometry | null {
  if (
    isRecord(value) &&
    (value.type === 'Polygon' || value.type === 'MultiPolygon') &&
    Array.isArray(value.coordinates)
  ) {
    return { type: value.type, coordinates: value.coordinates };
  }
  return null;
}

/** Accepts a Polygon/MultiPolygon geometry, a Feature, or a FeatureCollection with one feature. */
export function extractBoundary(text: string): ExtractResult {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return { ok: false, problem: { code: 'NOT_JSON' } };
  }
  if (!isRecord(parsed)) return { ok: false, problem: { code: 'NOT_OBJECT' } };

  let candidate: unknown = parsed;
  if (parsed.type === 'FeatureCollection') {
    const features = Array.isArray(parsed.features) ? parsed.features : [];
    if (features.length !== 1) {
      return { ok: false, problem: { code: 'FEATURE_COUNT', count: features.length } };
    }
    candidate = features[0];
  }
  if (isRecord(candidate) && candidate.type === 'Feature') candidate = candidate.geometry;

  const geometry = asGeometry(candidate);
  return geometry ? { ok: true, geometry } : { ok: false, problem: { code: 'NOT_POLYGON' } };
}

/** Rings as [lng, lat] pairs, skipping anything malformed (the preview is best effort). */
function ringsOf(geometry: BoundaryGeometry): [number, number][][] {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  const rings: [number, number][][] = [];
  for (const polygon of polygons) {
    if (!Array.isArray(polygon)) continue;
    for (const ring of polygon) {
      if (!Array.isArray(ring)) continue;
      const points = ring.filter(
        (p): p is [number, number] =>
          Array.isArray(p) && typeof p[0] === 'number' && typeof p[1] === 'number',
      );
      if (points.length > 1) rings.push(points);
    }
  }
  return rings;
}

export interface Outline {
  /** SVG path data in a viewBox of `0 0 width height`. */
  path: string;
  width: number;
  height: number;
  /** Bounding box, shown next to the drawing: [minLng, minLat, maxLng, maxLat]. */
  bbox: [number, number, number, number];
}

/**
 * Projects the rings into an SVG box (equirectangular, with longitude scaled by cos(latitude) so
 * shapes keep their proportions). North is up.
 */
export function outlineOf(geometry: BoundaryGeometry, size = 200): Outline | null {
  const rings = ringsOf(geometry);
  const all = rings.flat();
  if (all.length === 0) return null;
  const lngs = all.map((p) => p[0]);
  const lats = all.map((p) => p[1]);
  const [minLng, maxLng] = [Math.min(...lngs), Math.max(...lngs)];
  const [minLat, maxLat] = [Math.min(...lats), Math.max(...lats)];
  const kx = Math.cos((((minLat + maxLat) / 2) * Math.PI) / 180);
  const spanX = Math.max((maxLng - minLng) * kx, 1e-9);
  const spanY = Math.max(maxLat - minLat, 1e-9);
  const scale = size / Math.max(spanX, spanY);
  const width = Math.max(spanX * scale, 1);
  const height = Math.max(spanY * scale, 1);
  const fmt = (n: number) => Number(n.toFixed(2));
  const path = rings
    .map(
      (ring) =>
        ring
          .map(
            ([lng, lat], i) =>
              `${i === 0 ? 'M' : 'L'}${fmt((lng - minLng) * kx * scale)},${fmt((maxLat - lat) * scale)}`,
          )
          .join(' ') + ' Z',
    )
    .join(' ');
  return { path, width: fmt(width), height: fmt(height), bbox: [minLng, minLat, maxLng, maxLat] };
}
