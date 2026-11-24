import { describe, expect, it } from 'vitest';
import { extractBoundary, outlineOf } from '../../src/lib/geojson';

const ring = [
  [44.18, 15.35],
  [44.22, 15.35],
  [44.22, 15.39],
  [44.18, 15.39],
  [44.18, 15.35],
];
const polygon = { type: 'Polygon', coordinates: [ring] };

describe('extractBoundary', () => {
  it('accepts a geometry, a Feature and a one-feature FeatureCollection', () => {
    const feature = { type: 'Feature', properties: {}, geometry: polygon };
    for (const input of [polygon, feature, { type: 'FeatureCollection', features: [feature] }]) {
      expect(extractBoundary(JSON.stringify(input))).toEqual({ ok: true, geometry: polygon });
    }
    const multi = { type: 'MultiPolygon', coordinates: [[ring]] };
    expect(extractBoundary(JSON.stringify(multi))).toEqual({ ok: true, geometry: multi });
  });

  it('explains what is wrong', () => {
    expect(extractBoundary('{ not json')).toEqual({
      ok: false,
      message: 'This is not valid JSON.',
    });
    expect(extractBoundary('[1,2]')).toMatchObject({ ok: false });
    expect(extractBoundary(JSON.stringify({ type: 'Point', coordinates: [44, 15] }))).toEqual({
      ok: false,
      message: 'The boundary must be a Polygon or MultiPolygon.',
    });
    const two = { type: 'FeatureCollection', features: [{}, {}] };
    expect(extractBoundary(JSON.stringify(two))).toEqual({
      ok: false,
      message: 'The FeatureCollection has 2 features; paste exactly one area.',
    });
  });
});

describe('outlineOf', () => {
  it('draws a north-up outline that keeps proportions', () => {
    const outline = outlineOf({ type: 'Polygon', coordinates: [ring] }, 200);
    expect(outline).not.toBeNull();
    expect(outline!.bbox).toEqual([44.18, 15.35, 44.22, 15.39]);
    // 0.04° of longitude at ~15.4°N is ~0.964 × 0.04° of latitude: slightly taller than wide.
    expect(outline!.height).toBe(200);
    expect(outline!.width).toBeCloseTo(192.8, 0);
    // First point is the south-west corner: left edge, bottom of the box.
    expect(outline!.path.startsWith('M0,200')).toBe(true);
    expect(outline!.path.endsWith('Z')).toBe(true);
  });

  it('returns null when there is nothing to draw', () => {
    expect(outlineOf({ type: 'Polygon', coordinates: [] })).toBeNull();
  });
});
