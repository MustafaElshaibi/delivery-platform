import { straightLineDistance, type StraightLineDistance } from '../../../common/geo/distance.js';

/**
 * Branch delivery coverage (T-GEO-008, DC-003). Pure: no NestJS, Prisma or PostGIS.
 *
 * Coverage is explicit per branch:
 *  - CITY_WIDE: every active service area of the branch's city, minus the excluded areas. Only
 *    when Operations chose it.
 *  - SELECTED_AREAS: only the included areas (of the branch's city). A new branch starts here
 *    with no areas, so it serves nobody until Operations sets its coverage.
 *  - Optionally a maximum straight-line distance from the branch, on top of the areas.
 * The service area that decides delivery fees (pricing by SERVICE_AREA scope) is the most
 * specific covering area the branch serves.
 */

export type CoverageMode = 'CITY_WIDE' | 'SELECTED_AREAS';

export interface StoreCoverage {
  mode: CoverageMode;
  /** SELECTED_AREAS: the areas served. */
  includedAreaIds: readonly string[];
  /** CITY_WIDE: areas of the city not served. */
  excludedAreaIds: readonly string[];
  /** Straight-line limit from the branch in metres, or null for none. */
  maxDistanceMeters: number | null;
}

/** An active service area covering the delivery point (from the geo module), smallest first. */
export interface CoveringArea {
  areaId: string;
  cityId: string;
}

export const MIN_DISTANCE_METERS = 100;
export const MAX_DISTANCE_METERS = 100_000;
export const MAX_COVERAGE_AREAS = 200;

/** Whether the branch serves anything at all (a branch with no coverage cannot be opened). */
export function hasCoverage(c: StoreCoverage): boolean {
  return c.mode === 'CITY_WIDE' || c.includedAreaIds.length > 0;
}

/**
 * The service area through which the branch delivers to a point, or null when it does not.
 * `areas` are the active areas covering the point, most specific (smallest) first.
 */
export function servingArea(
  coverage: StoreCoverage,
  store: { cityId: string; location: { lat: number; lng: number } },
  point: { lat: number; lng: number },
  areas: readonly CoveringArea[],
): CoveringArea | null {
  if (
    coverage.maxDistanceMeters !== null &&
    distanceMeters(store.location, point).meters > coverage.maxDistanceMeters
  ) {
    return null;
  }
  const included = new Set(coverage.includedAreaIds);
  const excluded = new Set(coverage.excludedAreaIds);
  for (const area of areas) {
    if (area.cityId !== store.cityId) continue;
    if (coverage.mode === 'CITY_WIDE' ? !excluded.has(area.areaId) : included.has(area.areaId)) {
      return area;
    }
  }
  return null;
}

/** Great-circle distance in metres (haversine, mean Earth radius). */
export function distanceMeters(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): StraightLineDistance {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return straightLineDistance(2 * 6_371_008.8 * Math.asin(Math.min(1, Math.sqrt(h))));
}

export type CoverageIssue = { field: string; issue: string };

/**
 * Checks a coverage setting for shape only (which areas exist and belong to the city is checked
 * against the database by the service). Returns the problems, empty when valid.
 */
export function coverageIssues(c: StoreCoverage): CoverageIssue[] {
  const issues: CoverageIssue[] = [];
  const ids = [...c.includedAreaIds, ...c.excludedAreaIds];
  if (new Set(ids).size !== ids.length) {
    issues.push({ field: 'areas', issue: 'an area is listed twice' });
  }
  if (
    c.includedAreaIds.length > MAX_COVERAGE_AREAS ||
    c.excludedAreaIds.length > MAX_COVERAGE_AREAS
  ) {
    issues.push({ field: 'areas', issue: `at most ${MAX_COVERAGE_AREAS} areas` });
  }
  if (c.mode === 'CITY_WIDE' && c.includedAreaIds.length > 0) {
    issues.push({ field: 'includedAreaIds', issue: 'city-wide coverage takes exclusions only' });
  }
  if (c.mode === 'SELECTED_AREAS' && c.excludedAreaIds.length > 0) {
    issues.push({
      field: 'excludedAreaIds',
      issue: 'selected-area coverage takes inclusions only',
    });
  }
  if (
    c.maxDistanceMeters !== null &&
    (!Number.isInteger(c.maxDistanceMeters) ||
      c.maxDistanceMeters < MIN_DISTANCE_METERS ||
      c.maxDistanceMeters > MAX_DISTANCE_METERS)
  ) {
    issues.push({
      field: 'maxDistanceMeters',
      issue: `a whole number from ${MIN_DISTANCE_METERS} to ${MAX_DISTANCE_METERS}, or null`,
    });
  }
  return issues;
}
