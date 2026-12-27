import type { StyleSpecification } from 'maplibre-gl';
import { describe, expect, it } from 'vitest';
import {
  boundaryFrom,
  circleRing,
  decodePolyline,
  editableRings,
  metersBetween,
} from '../src/geometry';
import { pinSvg } from '../src/pins';
import { emptyStyle, escapeHtml, rasterStyle, resolveStyle } from '../src/style';
import type { MapTiles, Position } from '../src/types';

const square = (x: number, y: number, size = 0.01): Position[] => [
  [x, y],
  [x + size, y],
  [x + size, y + size],
  [x, y + size],
  [x, y],
];
const tiles: MapTiles = {
  enabled: true,
  urlTemplate: 'https://f.example/v-light-ar/{z}/{x}/{y}.png',
  styledUrlTemplate: 'https://f.example/v-{style}/{z}/{x}/{y}.png',
  vectorStyleUrl: null,
  attribution: '© <b>OSM</b>',
  minZoom: 8,
  maxZoom: 16,
  bounds: null,
};

describe('boundaries', () => {
  it('splits a multi-part zone to edit it and joins it again', () => {
    const zone = {
      type: 'MultiPolygon' as const,
      coordinates: [[square(45, 12)], [square(46, 12)]],
    };
    const rings = editableRings(zone)!;
    expect(rings).toHaveLength(2);
    expect(boundaryFrom(rings)).toEqual(zone);
    expect(boundaryFrom([rings[0]!])).toEqual({ type: 'Polygon', coordinates: [square(45, 12)] });
  });

  it('does not offer to edit a zone with a hole, which drawing would fill', () => {
    const coordinates = [square(45, 12, 0.1), square(45.02, 12.02)];
    expect(editableRings({ type: 'Polygon', coordinates })).toBeNull();
  });

  it('drops corners that rounding makes equal, and closes the ring', () => {
    const ring: Position[] = [
      [45, 12],
      [45.00000001, 12],
      [45.1, 12],
      [45.1, 12.1],
    ];
    expect(boundaryFrom([ring])).toEqual({
      type: 'Polygon',
      coordinates: [
        [
          [45, 12],
          [45.1, 12],
          [45.1, 12.1],
          [45, 12],
        ],
      ],
    });
    expect(boundaryFrom([])).toBeNull();
  });
});

describe('lines and distances', () => {
  it('reads an encoded polyline as longitude, latitude', () => {
    expect(decodePolyline('_p~iF~ps|U_ulLnnqC_mqNvxq`@')).toEqual([
      [-120.2, 38.5],
      [-120.95, 40.7],
      [-126.453, 43.252],
    ]);
    expect(() => decodePolyline('_p~iF~')).toThrow();
  });

  it('draws a distance limit at its real size', () => {
    const at: Position = [45.03, 12.78];
    for (const corner of circleRing(at, 3000)) {
      expect(metersBetween(at, corner)).toBeGreaterThan(2980);
      expect(metersBetween(at, corner)).toBeLessThan(3020);
    }
  });
});

describe('styles', () => {
  it('resolves the links of a vector style against its own address', () => {
    const style = resolveStyle(
      {
        version: 8,
        glyphs: 'fonts/{fontstack}/{range}.pbf',
        sources: { city: { type: 'vector', url: 'pmtiles://city.pmtiles' } },
        layers: [],
      } as StyleSpecification,
      'https://f.example/map-tiles/v1/dark-en.json',
    );
    expect(style.glyphs).toBe('https://f.example/map-tiles/v1/fonts/{fontstack}/{range}.pbf');
    expect(style.sources.city).toMatchObject({
      url: 'pmtiles://https://f.example/map-tiles/v1/city.pmtiles',
    });
  });

  it('picks the pictures of the theme and language, and escapes the attribution', () => {
    const { style } = rasterStyle(tiles, 'dark', 'en');
    expect(style.sources.city).toMatchObject({
      tiles: ['https://f.example/v-dark-en/{z}/{x}/{y}.png'],
      minzoom: 8,
      maxzoom: 16,
    });
    expect(JSON.stringify(style)).not.toContain('<b>');
    expect(escapeHtml('a & "b"')).toBe('a &#38; &#34;b&#34;');
    const plain = rasterStyle({ ...tiles, styledUrlTemplate: null }, 'dark', 'en');
    expect(plain.style.sources.city).toMatchObject({ tiles: [tiles.urlTemplate] });
  });

  it('has a map without any provider', () => {
    expect(emptyStyle('light')).toMatchObject({ source: 'none', labels: false });
  });
});

it('gives couriers, stores and customers different shapes, not only colours', () => {
  const at: Position = [45, 12];
  const pin = { id: '1', at, icon: 'shop', tone: 'store' } as const;
  expect(pinSvg({ ...pin, shape: 'store' })).toContain('<rect');
  expect(pinSvg({ ...pin, shape: 'courier' })).toContain('<circle');
  expect(pinSvg({ ...pin, shape: 'customer' })).not.toMatch(/<rect|<circle/);
  expect(pinSvg({ ...pin, shape: 'store', selected: true })).toContain('#ff5a00');
});
