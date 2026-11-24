import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Abuse/hygiene limit, not a commercial value: a customer rarely needs more than a handful of
 * saved places.
 */
export const MAX_ADDRESSES_PER_CUSTOMER = 20;

/** 6 decimals ≈ 11 cm: more precision is GPS noise and leaks nothing useful. */
const COORDINATE_DECIMALS = 6;

export interface Coordinates {
  lat: number;
  lng: number;
}

/**
 * Validates and normalises a map pin. Rejects (0,0) — the value broken GPS/geocoders return —
 * so a bad pin never reaches a courier. Service-area coverage is checked at checkout (T-GEO-001).
 */
export function normalizeCoordinates(input: Coordinates): Coordinates {
  const { lat, lng } = input;
  const valid =
    Number.isFinite(lat) &&
    Number.isFinite(lng) &&
    lat >= -90 &&
    lat <= 90 &&
    lng >= -180 &&
    lng <= 180 &&
    !(lat === 0 && lng === 0);
  if (!valid) {
    throw new DomainError('INVALID_INPUT', 'INVALID_LOCATION', 'The map location is not valid.', [
      { field: 'location', issue: 'must be a real latitude/longitude pin' },
    ]);
  }
  const factor = 10 ** COORDINATE_DECIMALS;
  return { lat: Math.round(lat * factor) / factor, lng: Math.round(lng * factor) / factor };
}

/** Trims text; empty optional text becomes null. */
export function cleanOptional(value: string | null | undefined): string | null | undefined {
  if (value === undefined) return undefined;
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}
