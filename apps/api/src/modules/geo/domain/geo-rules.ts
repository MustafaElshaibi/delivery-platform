import { DomainError, type ErrorDetail } from '../../../common/errors/domain-error.js';

/**
 * Geography rules (T-GEO-001). Framework-free.
 *
 * Coordinate order is the classic source of bugs, so the API uses two explicit shapes:
 * - points are `{ lat, lng }` objects (docs/api-contracts.md);
 * - boundaries are standard GeoJSON, whose positions are `[lng, lat]` (RFC 7946 §3.1.1).
 * Structure is validated here; geometric validity (self-intersections) is checked by PostGIS.
 */

export interface LatLng {
  lat: number;
  lng: number;
}

export type Position = [number, number];
/** One polygon: an outer ring followed by optional holes. */
export type PolygonCoordinates = Position[][];

export interface MultiPolygonGeoJson {
  type: 'MultiPolygon';
  coordinates: PolygonCoordinates[];
}

/** Hygiene limits, not business values: they bound request size and query cost. */
export const MAX_POLYGONS = 50;
export const MAX_VERTICES = 10_000;

const CITY_CODE = /^[a-z][a-z0-9-]{1,49}$/;

function invalid(code: string, message: string, details: ErrorDetail[] = []): DomainError {
  return new DomainError('INVALID_INPUT', code, message, details);
}

const isRecord = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

/** A real map pin: finite, in range, and not (0,0), the value broken GPS/geocoders return. */
export function validatePoint(point: LatLng, field = 'location'): LatLng {
  const { lat, lng } = point;
  const ok =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0);
  if (!ok) {
    throw invalid('INVALID_LOCATION', 'The map location is not valid.', [
      { field, issue: 'must be a real { lat, lng } pin' },
    ]);
  }
  return { lat, lng };
}

/**
 * Parses a GeoJSON Polygon or MultiPolygon geometry and returns it as a MultiPolygon.
 * Rejects anything that is not a plain 2D geometry with closed rings of at least 4 positions.
 */
export function parseBoundary(input: unknown, field = 'boundary'): MultiPolygonGeoJson {
  const fail = (issue: string) =>
    invalid('INVALID_BOUNDARY', 'The service-area boundary is not valid GeoJSON.', [
      { field, issue },
    ]);

  if (!isRecord(input) || !Array.isArray(input.coordinates)) {
    throw fail('must be a GeoJSON Polygon or MultiPolygon geometry');
  }
  let polygons: unknown[];
  if (input.type === 'Polygon') polygons = [input.coordinates];
  else if (input.type === 'MultiPolygon') polygons = input.coordinates;
  else throw fail('type must be Polygon or MultiPolygon');

  if (polygons.length < 1 || polygons.length > MAX_POLYGONS) {
    throw fail(`must contain 1–${MAX_POLYGONS} polygons`);
  }

  let vertices = 0;
  const parsed: PolygonCoordinates[] = polygons.map((polygon, p) => {
    if (!Array.isArray(polygon) || polygon.length < 1) {
      throw fail(`polygon ${p} must have an outer ring`);
    }
    return polygon.map((ring: unknown, r) => {
      if (!Array.isArray(ring) || ring.length < 4) {
        throw fail(`polygon ${p} ring ${r} needs at least 4 positions`);
      }
      const positions = ring.map((pos: unknown, i): Position => {
        if (
          !Array.isArray(pos) ||
          pos.length !== 2 ||
          typeof pos[0] !== 'number' ||
          typeof pos[1] !== 'number' ||
          !Number.isFinite(pos[0]) ||
          !Number.isFinite(pos[1])
        ) {
          throw fail(`polygon ${p} ring ${r} position ${i} must be [lng, lat]`);
        }
        const [lng, lat] = pos as [number, number];
        if (lng < -180 || lng > 180 || lat < -90 || lat > 90) {
          throw fail(`polygon ${p} ring ${r} position ${i} is out of range ([lng, lat] order)`);
        }
        return [lng, lat];
      });
      const first = positions[0]!;
      const last = positions[positions.length - 1]!;
      if (first[0] !== last[0] || first[1] !== last[1]) {
        throw fail(`polygon ${p} ring ${r} must be closed (first position = last position)`);
      }
      vertices += positions.length;
      if (vertices > MAX_VERTICES) throw fail(`at most ${MAX_VERTICES} positions in total`);
      return positions;
    });
  });

  return { type: 'MultiPolygon', coordinates: parsed };
}

export function boundaryVertexCount(boundary: MultiPolygonGeoJson): number {
  return boundary.coordinates.flat().reduce((n, ring) => n + ring.length, 0);
}

export function validateCityCode(code: string): string {
  if (!CITY_CODE.test(code)) {
    throw invalid('INVALID_CITY', 'City code is not valid.', [
      {
        field: 'code',
        issue: 'lowercase letters, digits or "-", 2–50 chars, starting with a letter',
      },
    ]);
  }
  return code;
}

/** Trims a display name; 1–100 characters after trimming. */
export function cleanName(value: string, field: string): string {
  const trimmed = value.trim();
  if (trimmed.length < 1 || trimmed.length > 100) {
    throw invalid('VALIDATION_FAILED', `${field} is not valid.`, [
      { field, issue: '1–100 characters' },
    ]);
  }
  return trimmed;
}

/** Accepts IANA zone names (including aliases such as Asia/Aden). The DB re-checks. */
export function validateTimezone(timezone: string): string {
  try {
    new Intl.DateTimeFormat('en', { timeZone: timezone });
  } catch {
    throw invalid('INVALID_TIMEZONE', 'Time zone is not valid.', [
      { field: 'timezone', issue: 'must be an IANA time zone such as Asia/Aden' },
    ]);
  }
  if (!timezone.includes('/') && timezone !== 'UTC') {
    // Intl also accepts offsets like "+03:00"; cities need a named zone (DST rules, history).
    throw invalid('INVALID_TIMEZONE', 'Time zone is not valid.', [
      { field: 'timezone', issue: 'must be a named IANA zone, not an offset' },
    ]);
  }
  return timezone;
}
