import {
  MAP_CAPABILITIES,
  mapProvidersSchema,
  NO_MAP_PROVIDERS,
  tileUrlProblem,
} from './map-providers.js';

const TILES = {
  provider: 'self_hosted',
  enabled: true,
  attribution: '© OpenStreetMap contributors',
  cacheTtlSeconds: null,
  urlTemplate: 'https://tiles.example.com/{z}/{x}/{y}.png',
} as const;
const ok = (value: object) =>
  mapProvidersSchema.safeParse({ ...NO_MAP_PROVIDERS, ...value }).success;

describe('map providers (T-GEO-010, D-020)', () => {
  it('nothing is selected or on by default', () => {
    expect(mapProvidersSchema.safeParse(NO_MAP_PROVIDERS).success).toBe(true);
    for (const capability of MAP_CAPABILITIES) {
      expect(NO_MAP_PROVIDERS[capability]).toMatchObject({ provider: null, enabled: false });
    }
  });

  it('each capability takes its own provider, only one that offers it', () => {
    const choice = (provider: string) => ({
      provider,
      enabled: true,
      attribution: 'credit',
      cacheTtlSeconds: 3600,
    });
    expect(ok({ tiles: TILES, routing: choice('osrm'), geocoding: choice('google') })).toBe(true);
    expect(ok({ geocoding: choice('osrm') })).toBe(false);
    expect(ok({ tiles: { ...TILES, provider: 'google' } })).toBe(false);
    expect(ok({ routing: choice('nobody') })).toBe(false);
  });

  it('switching on needs a provider, attribution and (for tiles) an address', () => {
    expect(ok({ tiles: { ...TILES, provider: null } })).toBe(false);
    expect(ok({ tiles: { ...TILES, attribution: null } })).toBe(false);
    expect(ok({ tiles: { ...TILES, urlTemplate: null } })).toBe(false);
    expect(ok({ tiles: { ...TILES, enabled: false, attribution: null } })).toBe(true);
  });

  it('refuses the public OSM servers, keys in the address and non-tile addresses', () => {
    for (const bad of [
      'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://{s}.tile.openstreetmap.org/{z}/{x}/{y}.png',
      'https://TILE.OpenStreetMap.org./{z}/{x}/{y}.png',
      'https://nominatim.openstreetmap.org/{z}/{x}/{y}',
      'https://a.tile.osm.org/{z}/{x}/{y}.png',
      'https://tiles.example.com/{z}/{x}/{y}.png?key=abc',
      'https://tiles.example.com/{z}/{x}/{y}.png?access_token=abc',
      'https://user:pass@tiles.example.com/{z}/{x}/{y}.png',
      'http://tiles.example.com/{z}/{x}/{y}.png',
      'https://tiles.example.com/map.png',
      'not a url',
    ]) {
      expect([bad, tileUrlProblem(bad)]).not.toEqual([bad, null]);
    }
    expect(tileUrlProblem('https://{s}.tiles.example.com/{z}/{x}/{y}.png?style=light')).toBeNull();
  });

  it('takes one address for all styles, and a vector style of our own only', () => {
    expect(
      ok({ tiles: { ...TILES, urlTemplate: 'https://t.example.com/v1-{style}/{z}/{x}/{y}.png' } }),
    ).toBe(true);
    const vector = (vectorStyleUrl: string) => ok({ tiles: { ...TILES, vectorStyleUrl } });
    expect(vector('https://files.example.com/map-tiles/v1/{style}.json')).toBe(true);
    for (const bad of [
      'http://files.example.com/{style}.json',
      'https://files.example.com/{style}.json?key=abc',
      'https://vector.openstreetmap.org/{style}.json',
      '/map-tiles/v1/{style}.json',
    ]) {
      expect([bad, vector(bad)]).toEqual([bad, false]);
    }
  });

  it('takes a known design, and an address that holds it', () => {
    const tiles = (patch: object) => ok({ tiles: { ...TILES, ...patch } });
    expect(
      tiles({
        design: 'streets',
        urlTemplate: 'https://t.example.com/v1-{design}-{style}/{z}/{x}/{y}.png',
        vectorStyleUrl: 'https://t.example.com/v1/{design}-{style}.json',
      }),
    ).toBe(true);
    expect(tiles({ design: 'google' })).toBe(false);
  });

  it('a tiles value stored before zooms and bounds still parses with the same meaning', () => {
    const stored = { ...NO_MAP_PROVIDERS, tiles: { ...TILES } };
    const parsed = mapProvidersSchema.parse(stored);
    expect(parsed.tiles).toEqual({
      ...TILES,
      vectorStyleUrl: null,
      design: 'streets',
      minZoom: null,
      maxZoom: null,
      bounds: null,
    });
    expect({ ...parsed, tiles: TILES }).toEqual(stored);
  });

  it('takes the source zooms (0 to 22, in order) and refuses others', () => {
    const tiles = (patch: object) => ok({ tiles: { ...TILES, ...patch } });
    expect(tiles({ minZoom: 8, maxZoom: 16 })).toBe(true);
    expect(tiles({ minZoom: 0, maxZoom: 22 })).toBe(true);
    expect(tiles({ minZoom: 12, maxZoom: 12 })).toBe(true);
    expect(tiles({ minZoom: 8, maxZoom: null })).toBe(true);
    for (const bad of [
      { minZoom: -1 },
      { maxZoom: 23 },
      { maxZoom: 16.5 },
      { minZoom: '8' },
      { minZoom: 17, maxZoom: 16 },
    ]) {
      expect([bad, tiles(bad)]).toEqual([bad, false]);
    }
  });

  it('takes bounds as a real box and refuses others', () => {
    const box = { west: 44.75, south: 12.7, east: 45.25, north: 13.05 };
    const tiles = (bounds: unknown) => ok({ tiles: { ...TILES, bounds } });
    expect(tiles(box)).toBe(true);
    expect(tiles(null)).toBe(true);
    for (const bad of [
      { ...box, west: 45.25 },
      { ...box, west: 46 },
      { ...box, south: 13.05 },
      { ...box, south: 14 },
      { ...box, west: -181 },
      { ...box, east: 181 },
      { ...box, south: -91 },
      { ...box, north: 91 },
      { west: 44.75, south: 12.7, east: 45.25 },
      { ...box, extra: 1 },
    ]) {
      expect([bad, tiles(bad)]).toEqual([bad, false]);
    }
  });
});
