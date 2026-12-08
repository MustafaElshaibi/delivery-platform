import { straightLineDistance, type StraightLineDistance } from '../../../common/geo/distance.js';

/**
 * Courier location plausibility (delivery-lifecycle.md "Courier actions"; D-008, D-020). Pure.
 * A point older than 2 minutes, or implying more than 150 km/h from the previous usable point, is
 * stored with a flag and never used for dispatch. Distances are straight-line estimates.
 */

export const MAX_LOCATION_AGE_MS = 2 * 60_000;
export const MAX_SPEED_KMH = 150;
/** Device clocks may run slightly ahead; a fix up to this far in the future is clamped to now. */
export const MAX_CLOCK_SKEW_MS = 30_000;

export interface Fix {
  lat: number;
  lng: number;
  recordedAt: Date;
}

export type LocationFlag = 'STALE' | 'IMPLAUSIBLE_SPEED' | 'FUTURE' | null;

const EARTH_RADIUS_KM = 6371.0088;

/** Great-circle distance in metres (straight line; never presented as road distance). */
export function haversineDistance(
  a: { lat: number; lng: number },
  b: { lat: number; lng: number },
): StraightLineDistance {
  const rad = (d: number) => (d * Math.PI) / 180;
  const dLat = rad(b.lat - a.lat);
  const dLng = rad(b.lng - a.lng);
  const h =
    Math.sin(dLat / 2) ** 2 + Math.cos(rad(a.lat)) * Math.cos(rad(b.lat)) * Math.sin(dLng / 2) ** 2;
  return straightLineDistance(2 * EARTH_RADIUS_KM * 1000 * Math.asin(Math.min(1, Math.sqrt(h))));
}

/**
 * Classifies a new fix against the server clock and the previous usable fix. FUTURE means the
 * device clock is more than the allowed skew ahead: the point is rejected, not stored.
 */
export function classifyFix(fix: Fix, previous: Fix | null, now: Date): LocationFlag {
  const age = now.getTime() - fix.recordedAt.getTime();
  if (age < -MAX_CLOCK_SKEW_MS) return 'FUTURE';
  if (age > MAX_LOCATION_AGE_MS) return 'STALE';
  if (previous) {
    const hours = (fix.recordedAt.getTime() - previous.recordedAt.getTime()) / 3_600_000;
    if (hours <= 0) return 'STALE'; // not newer than what we already use
    const km = haversineDistance(previous, fix).meters / 1000;
    if (km / hours > MAX_SPEED_KMH) return 'IMPLAUSIBLE_SPEED';
  }
  return null;
}

/** The time stored for a usable fix: never in the future of the server clock. */
export function clampRecordedAt(recordedAt: Date, now: Date): Date {
  return recordedAt.getTime() > now.getTime() ? now : recordedAt;
}
