import { z } from 'zod';

/**
 * Map providers per capability (T-GEO-010, D-020). Which providers exist and what each can do is
 * code; which one is used, and whether it is on, is the `maps.providers` policy. Nothing is
 * selected by default: no provider has been bought. The capability lists say what may be chosen,
 * not what a contract allows; each provider's licence, attribution and caching terms must be
 * checked before it is switched on. Pure: no NestJS, Prisma or I/O.
 */

export const MAP_CAPABILITIES = [
  'tiles',
  'geocoding',
  'reverseGeocoding',
  'routing',
  'travelTime',
] as const;
export type MapCapability = (typeof MAP_CAPABILITIES)[number];

export const MAP_PROVIDER_IDS = [
  'google',
  'mapbox',
  'maptiler',
  'osrm',
  'photon',
  'self_hosted',
] as const;
/** Hidden from the admin provider catalogue; only fixtures may select it. */
export const MAP_TEST_PROVIDER_ID = 'test' as const;
export type MapProviderId = (typeof MAP_PROVIDER_IDS)[number] | typeof MAP_TEST_PROVIDER_ID;

export const MAP_PROVIDERS: Record<
  MapProviderId,
  { name: string; capabilities: readonly MapCapability[] }
> = {
  google: {
    name: 'Google Maps Platform',
    // Tiles are not offered here until there is a design for the provider's key (ADR-0025).
    capabilities: ['geocoding', 'reverseGeocoding', 'routing', 'travelTime'],
  },
  mapbox: { name: 'Mapbox', capabilities: MAP_CAPABILITIES },
  maptiler: { name: 'MapTiler', capabilities: ['tiles', 'geocoding', 'reverseGeocoding'] },
  osrm: { name: 'OSRM', capabilities: ['routing', 'travelTime'] },
  photon: { name: 'Photon', capabilities: ['geocoding', 'reverseGeocoding'] },
  self_hosted: { name: 'Self-hosted (OSM data)', capabilities: MAP_CAPABILITIES },
  test: { name: 'Test adapter (non-production only)', capabilities: MAP_CAPABILITIES },
};

/** The public OpenStreetMap servers are not a production service (D-020). */
const FORBIDDEN_HOSTS = ['openstreetmap.org', 'osm.org'];
/** A policy value is kept in revisions and the audit log, so it must never carry a key. */
const CREDENTIAL_PARAMETER = /key|token|secret|signature|password|auth/i;

/** The looks a map comes in: a theme and a label language (deploy/maps/style). */
export const MAP_STYLES = ['light-ar', 'light-en', 'dark-ar', 'dark-en'] as const;
export const DEFAULT_MAP_STYLE = MAP_STYLES[0];
/** The designs a built map holds (deploy/maps/style/designs.mjs); chosen by the operator. */
export const MAP_DESIGNS = ['streets', 'wassel', 'delivery', 'mono'] as const;
export type MapDesign = (typeof MAP_DESIGNS)[number];
/** `{design}` in an address stands for the chosen design; clients never see the placeholder. */
export const DESIGN_PLACEHOLDER = '{design}';
/** `{style}` in a tile or style address stands for one of {@link MAP_STYLES}. */
export const STYLE_PLACEHOLDER = '{style}';

/** Why an address given to every client cannot be used, or null. */
export function mapUrlProblem(template: string): string | null {
  let url: URL;
  try {
    // `{s}`-style host placeholders are replaced so that the rest can be parsed.
    url = new URL(template.replace(/\{[a-z]+\}/g, 'a'));
  } catch {
    return 'must be an https:// address';
  }
  if (url.protocol !== 'https:' || /\s/.test(template)) return 'must be an https:// address';
  const host = url.hostname.replace(/\.$/, '');
  if (FORBIDDEN_HOSTS.some((h) => host === h || host.endsWith(`.${h}`))) {
    return 'the public OpenStreetMap servers may not be used';
  }
  if (
    url.username ||
    url.password ||
    [...url.searchParams.keys()].some((k) => CREDENTIAL_PARAMETER.test(k))
  ) {
    return 'must not contain a key or password';
  }
  return null;
}

/** Why a tile URL template cannot be used, or null. */
export function tileUrlProblem(template: string): string | null {
  const problem = mapUrlProblem(template);
  if (problem) return problem;
  return ['{z}', '{x}', '{y}'].every((p) => template.includes(p))
    ? null
    : 'must contain {z}, {x}, {y}';
}

const MAX_CACHE_SECONDS = 365 * 24 * 3600;

const common = {
  provider: z.enum([...MAP_PROVIDER_IDS, MAP_TEST_PROVIDER_ID]).nullable(),
  enabled: z.boolean(),
  /** The credit the provider requires; shown wherever its results are shown. */
  attribution: z.string().trim().min(1).max(300).nullable(),
  /** How long results may be stored; null = they are not stored. */
  cacheTtlSeconds: z.number().int().min(60).max(MAX_CACHE_SECONDS).nullable(),
};

type Choice = {
  provider: MapProviderId | null;
  enabled: boolean;
  attribution: string | null;
};

function checkChoice(capability: MapCapability, value: Choice, ctx: z.RefinementCtx): void {
  const issue = (path: string, message: string) =>
    ctx.addIssue({ code: 'custom', path: [path], message });
  if (value.provider && !MAP_PROVIDERS[value.provider].capabilities.includes(capability)) {
    issue('provider', 'this provider does not offer this capability');
  }
  if (!value.enabled) return;
  if (!value.provider) issue('provider', 'choose a provider before switching it on');
  if (!value.attribution) issue('attribution', 'enter the attribution before switching it on');
}

const service = (capability: MapCapability) =>
  z
    .object(common)
    .strict()
    .superRefine((v, ctx) => checkChoice(capability, v, ctx));

const zoom = z.number().int().min(0).max(22).nullable().default(null);
const longitude = z.number().min(-180).max(180);
const latitude = z.number().min(-90).max(90);
/** The area the tile source covers (degrees, WGS 84). It does not say where delivery is served. */
const bounds = z
  .object({ west: longitude, south: latitude, east: longitude, north: latitude })
  .strict()
  .refine((b) => b.west < b.east, { path: ['east'], message: 'must be east of west' })
  .refine((b) => b.south < b.north, { path: ['north'], message: 'must be north of south' });

const tiles = z
  .object({
    ...common,
    urlTemplate: z.string().trim().max(500).nullable(),
    /** The MapLibre style for the web consoles (vector map); null = they draw the images. */
    vectorStyleUrl: z.string().trim().max(500).nullable().default(null),
    /** Fills `{design}` in both addresses; without the placeholder it changes nothing. */
    design: z.enum(MAP_DESIGNS).default('streets'),
    // Added by T-MOBILE-009: absent in values stored earlier, which then mean "not stated".
    minZoom: zoom,
    maxZoom: zoom,
    bounds: bounds.nullable().default(null),
  })
  .strict()
  .superRefine((v, ctx) => {
    checkChoice('tiles', v, ctx);
    if (v.minZoom !== null && v.maxZoom !== null && v.minZoom > v.maxZoom) {
      ctx.addIssue({ code: 'custom', path: ['maxZoom'], message: 'must not be below minZoom' });
    }
    const problem = v.urlTemplate ? tileUrlProblem(v.urlTemplate) : null;
    if (problem) ctx.addIssue({ code: 'custom', path: ['urlTemplate'], message: problem });
    const styleProblem = v.vectorStyleUrl ? mapUrlProblem(v.vectorStyleUrl) : null;
    if (styleProblem) {
      ctx.addIssue({ code: 'custom', path: ['vectorStyleUrl'], message: styleProblem });
    }
    if (v.enabled && !v.urlTemplate) {
      ctx.addIssue({ code: 'custom', path: ['urlTemplate'], message: 'enter the tile address' });
    }
  });

export const mapProvidersSchema = z
  .object({
    tiles,
    geocoding: service('geocoding'),
    reverseGeocoding: service('reverseGeocoding'),
    routing: service('routing'),
    travelTime: service('travelTime'),
  })
  .strict();

export type MapProvidersValue = z.infer<typeof mapProvidersSchema>;

const OFF = { provider: null, enabled: false, attribution: null, cacheTtlSeconds: null };

export const NO_MAP_PROVIDERS: MapProvidersValue = {
  tiles: {
    ...OFF,
    urlTemplate: null,
    vectorStyleUrl: null,
    design: 'streets',
    minZoom: null,
    maxZoom: null,
    bounds: null,
  },
  geocoding: OFF,
  reverseGeocoding: OFF,
  routing: OFF,
  travelTime: OFF,
};
