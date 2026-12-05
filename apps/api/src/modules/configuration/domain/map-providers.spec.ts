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
});
