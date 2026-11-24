import { DomainError } from '../../../common/errors/domain-error.js';
import {
  boundaryVertexCount,
  cleanName,
  MAX_POLYGONS,
  MAX_VERTICES,
  parseBoundary,
  validateCityCode,
  validatePoint,
  validateTimezone,
} from './geo-rules.js';

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (e) {
    if (e instanceof DomainError) return e.code;
    throw e;
  }
  return undefined;
}

/** A small square around central Sana'a, GeoJSON [lng, lat]. */
const square = [
  [44.18, 15.35],
  [44.22, 15.35],
  [44.22, 15.39],
  [44.18, 15.39],
  [44.18, 15.35],
];

describe('parseBoundary', () => {
  it('turns a Polygon into a MultiPolygon', () => {
    expect(parseBoundary({ type: 'Polygon', coordinates: [square] })).toEqual({
      type: 'MultiPolygon',
      coordinates: [[square]],
    });
  });

  it('keeps a MultiPolygon with holes', () => {
    const hole = [
      [44.19, 15.36],
      [44.2, 15.36],
      [44.2, 15.37],
      [44.19, 15.36],
    ];
    const parsed = parseBoundary({ type: 'MultiPolygon', coordinates: [[square, hole]] });
    expect(parsed.coordinates[0]).toHaveLength(2);
    expect(boundaryVertexCount(parsed)).toBe(9);
  });

  it('rejects other types and malformed shapes', () => {
    for (const bad of [
      null,
      'Polygon',
      { type: 'Point', coordinates: [44.2, 15.37] },
      { type: 'Feature', geometry: { type: 'Polygon', coordinates: [square] } },
      { type: 'Polygon' },
      { type: 'Polygon', coordinates: [] },
      { type: 'MultiPolygon', coordinates: [] },
      { type: 'Polygon', coordinates: [square.slice(0, 3)] },
    ]) {
      expect(codeOf(() => parseBoundary(bad))).toBe('INVALID_BOUNDARY');
    }
  });

  it('requires closed rings of 2D [lng, lat] positions in range', () => {
    const open = square.slice(0, 4).concat([[44.18, 15.36]]);
    const threeD = square.map(([x, y]) => [x, y, 0]);
    const outOfRange = square.map(([x, y]) => [x! + 200, y]);
    const stringy = square.map(([x, y]) => [String(x), y]);
    for (const ring of [open, threeD, outOfRange, stringy]) {
      expect(codeOf(() => parseBoundary({ type: 'Polygon', coordinates: [ring] }))).toBe(
        'INVALID_BOUNDARY',
      );
    }
  });

  it('enforces the polygon and vertex limits', () => {
    const many = Array.from({ length: MAX_POLYGONS + 1 }, () => [square]);
    expect(codeOf(() => parseBoundary({ type: 'MultiPolygon', coordinates: many }))).toBe(
      'INVALID_BOUNDARY',
    );
    const ring = Array.from({ length: MAX_VERTICES + 1 }, (_, i) => [44 + i / 1e6, 15]);
    ring.push(ring[0]!);
    expect(codeOf(() => parseBoundary({ type: 'Polygon', coordinates: [ring] }))).toBe(
      'INVALID_BOUNDARY',
    );
  });
});

describe('validatePoint', () => {
  it('accepts real pins and rejects (0,0), NaN and out-of-range values', () => {
    expect(validatePoint({ lat: 15.37, lng: 44.2 })).toEqual({ lat: 15.37, lng: 44.2 });
    for (const bad of [
      { lat: 0, lng: 0 },
      { lat: Number.NaN, lng: 44 },
      { lat: 91, lng: 44 },
      { lat: 15, lng: -181 },
    ]) {
      expect(codeOf(() => validatePoint(bad))).toBe('INVALID_LOCATION');
    }
  });
});

describe('city fields', () => {
  it('validates codes, names and time zones', () => {
    expect(validateCityCode('sanaa')).toBe('sanaa');
    expect(codeOf(() => validateCityCode('Sanaa'))).toBe('INVALID_CITY');
    expect(codeOf(() => validateCityCode('s'))).toBe('INVALID_CITY');
    expect(cleanName('  صنعاء  ', 'nameAr')).toBe('صنعاء');
    expect(codeOf(() => cleanName('   ', 'nameEn'))).toBe('VALIDATION_FAILED');
    expect(validateTimezone('Asia/Aden')).toBe('Asia/Aden');
    expect(codeOf(() => validateTimezone('Mars/Olympus'))).toBe('INVALID_TIMEZONE');
    expect(codeOf(() => validateTimezone('+03:00'))).toBe('INVALID_TIMEZONE');
  });
});
