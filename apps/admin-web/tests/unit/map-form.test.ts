import { describe, expect, it } from 'vitest';
import { designWorks, toRows, toValue } from '../../src/lib/map-form';

const off = { provider: null, enabled: false, attribution: null, cacheTtlSeconds: null };
const value = {
  tiles: {
    provider: 'self_hosted',
    enabled: true,
    attribution: 'credit',
    cacheTtlSeconds: 3600,
    urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
    vectorStyleUrl: 'https://tiles.example.com/v1/{style}.json',
    design: 'streets',
    minZoom: 0,
    maxZoom: 16,
    bounds: { west: 44.75, south: 12.7, east: 45.25, north: 13.05 },
  },
  geocoding: off,
  reverseGeocoding: off,
  routing: off,
  travelTime: off,
};

describe('map providers form', () => {
  it('keeps the zooms and bounds through the form, zero included', () => {
    expect(toValue(toRows(value))).toEqual(value);
  });

  it('says when an address would ignore the chosen design', () => {
    const urlTemplate = 'https://t.example/v-{design}-{style}/{z}/{x}/{y}.png';
    expect(designWorks({ urlTemplate, vectorStyleUrl: '' })).toBe(true);
    expect(designWorks({ urlTemplate, vectorStyleUrl: value.tiles.vectorStyleUrl })).toBe(false);
    expect(designWorks({ urlTemplate: '', vectorStyleUrl: '' })).toBe(false);
    expect(toRows({}).tiles.design).toBe('streets');
  });

  it('empty zoom and bounds fields mean not stated', () => {
    const tiles = { ...value.tiles, minZoom: null, maxZoom: null, bounds: null };
    expect(toValue(toRows({ ...value, tiles }))).toEqual({ ...value, tiles });
  });

  it('sends what is not a number, or a partly filled box, for the API to refuse', () => {
    const rows = toRows(value);
    rows.tiles = { ...rows.tiles, maxZoom: 'high', south: '', west: '-44.5' };
    expect(toValue(rows).tiles).toMatchObject({
      maxZoom: 'high',
      bounds: { west: -44.5, south: null, east: 45.25, north: 13.05 },
    });
  });
});
