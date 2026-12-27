import type { BoundaryGeometry, Bounds, Position } from './types';

/** A closed ring per polygon: what the drawing tool can hold (no holes). */
export type Ring = Position[];

const isPosition = (v: unknown): v is Position =>
  Array.isArray(v) && typeof v[0] === 'number' && typeof v[1] === 'number';

/** Polygons of a boundary, each a list of rings; malformed parts are left out. */
export function polygonsOf(geometry: BoundaryGeometry): Position[][][] {
  const polygons = geometry.type === 'Polygon' ? [geometry.coordinates] : geometry.coordinates;
  return polygons
    .filter(Array.isArray)
    .map((rings: unknown[]) =>
      rings
        .filter(Array.isArray)
        .map((ring: unknown[]) => ring.filter(isPosition).map(([x, y]): Position => [x, y]))
        .filter((ring) => ring.length > 3),
    )
    .filter((rings) => rings.length > 0);
}

/** The rings to edit by hand, or null when the boundary has a hole, which the tool cannot keep. */
export function editableRings(geometry: BoundaryGeometry): Ring[] | null {
  const polygons = polygonsOf(geometry);
  if (polygons.length === 0 || polygons.some((rings) => rings.length > 1)) return null;
  return polygons.map((rings) => rings[0]!);
}

/** About 10 cm: finer than anyone draws, and what the drawing tool accepts back. */
const round = (n: number) => Math.round(n * 1e6) / 1e6;

export const roundRing = (ring: Ring): Ring => {
  const points = ring.map(([x, y]): Position => [round(x), round(y)]);
  // Rounding can make neighbours equal; a repeated point is not a valid corner.
  const kept = points.filter(
    (p, i) => i === 0 || p[0] !== points[i - 1]![0] || p[1] !== points[i - 1]![1],
  );
  const [first, last] = [kept[0], kept.at(-1)];
  if (first && last && (first[0] !== last[0] || first[1] !== last[1])) kept.push([...first]);
  return kept;
};

export function boundaryFrom(rings: readonly Ring[]): BoundaryGeometry | null {
  const good = rings.map(roundRing).filter((ring) => ring.length > 3);
  if (good.length === 0) return null;
  return good.length === 1
    ? { type: 'Polygon', coordinates: [good[0]!] }
    : { type: 'MultiPolygon', coordinates: good.map((ring) => [ring]) };
}

export function boundsOf(points: readonly Position[]): Bounds | null {
  if (points.length === 0) return null;
  let [west, south, east, north] = [Infinity, Infinity, -Infinity, -Infinity];
  for (const [x, y] of points) {
    west = Math.min(west, x);
    east = Math.max(east, x);
    south = Math.min(south, y);
    north = Math.max(north, y);
  }
  return [west, south, east, north];
}

export const pointsOf = (geometry: BoundaryGeometry): Position[] => polygonsOf(geometry).flat(2);

const EARTH_METERS = 6_371_008.8;
const rad = (deg: number) => (deg * Math.PI) / 180;

export function metersBetween([x1, y1]: Position, [x2, y2]: Position): number {
  const a =
    Math.sin(rad(y2 - y1) / 2) ** 2 +
    Math.cos(rad(y1)) * Math.cos(rad(y2)) * Math.sin(rad(x2 - x1) / 2) ** 2;
  return 2 * EARTH_METERS * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** A circle on the ground as a ring, for a distance limit. */
export function circleRing([x, y]: Position, radiusMeters: number, corners = 72): Ring {
  const dy = (radiusMeters / EARTH_METERS) * (180 / Math.PI);
  const dx = dy / Math.cos(rad(y));
  const ring = Array.from({ length: corners }, (_, i): Position => {
    const angle = (i / corners) * 2 * Math.PI;
    return [x + dx * Math.cos(angle), y + dy * Math.sin(angle)];
  });
  return [...ring, ring[0]!];
}

/** Google's encoded polyline, precision 5 (what the route endpoints answer with). */
export function decodePolyline(encoded: string): Position[] {
  const line: Position[] = [];
  let [index, lat, lng] = [0, 0, 0];
  const next = () => {
    let [shift, result] = [0, 0];
    for (;;) {
      const byte = encoded.charCodeAt(index++) - 63;
      if (!(byte >= 0 && byte < 64)) throw new Error('not an encoded polyline');
      result |= (byte & 0x1f) << shift;
      shift += 5;
      if (byte < 0x20) break;
    }
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < encoded.length) {
    lat += next();
    lng += next();
    line.push([lng / 1e5, lat / 1e5]);
  }
  return line;
}
