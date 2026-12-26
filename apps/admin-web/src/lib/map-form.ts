import type { JsonObject } from '../server/policies.functions';

/** The `maps.providers` policy as typed into the admin Maps page, and back. */
export const CAPABILITIES = [
  'tiles',
  'geocoding',
  'reverseGeocoding',
  'routing',
  'travelTime',
] as const;
export type Capability = (typeof CAPABILITIES)[number];

/** The designs of our own map (deploy/maps/style/designs.mjs); the first is the default. */
export const DESIGNS = ['streets', 'wassel', 'delivery', 'mono'] as const;
export type Design = (typeof DESIGNS)[number];
/** The chosen design reaches the map only through an address that holds `{design}`. */
export const designWorks = (r: Pick<Row, 'urlTemplate' | 'vectorStyleUrl'>) =>
  [r.urlTemplate, r.vectorStyleUrl].every((a) => a.trim() === '' || a.includes('{design}')) &&
  r.urlTemplate.trim() !== '';

export const BOUND_FIELDS = ['west', 'south', 'east', 'north'] as const;

/** One capability as typed into the form. Only tiles uses the last fields. */
export interface Row {
  provider: string;
  enabled: boolean;
  attribution: string;
  cacheTtlSeconds: string;
  urlTemplate: string;
  vectorStyleUrl: string;
  design: string;
  minZoom: string;
  maxZoom: string;
  west: string;
  south: string;
  east: string;
  north: string;
}

export function toRows(value: JsonObject): Record<Capability, Row> {
  return Object.fromEntries(
    CAPABILITIES.map((c) => {
      const v = (value[c] ?? {}) as JsonObject;
      const bounds = (v.bounds ?? {}) as JsonObject;
      const text = (from: JsonObject, name: string) =>
        from[name] == null ? '' : String(from[name]);
      return [
        c,
        {
          provider: text(v, 'provider'),
          enabled: v.enabled === true,
          attribution: text(v, 'attribution'),
          cacheTtlSeconds: text(v, 'cacheTtlSeconds'),
          urlTemplate: text(v, 'urlTemplate'),
          vectorStyleUrl: text(v, 'vectorStyleUrl'),
          design: text(v, 'design') || DESIGNS[0],
          minZoom: text(v, 'minZoom'),
          maxZoom: text(v, 'maxZoom'),
          west: text(bounds, 'west'),
          south: text(bounds, 'south'),
          east: text(bounds, 'east'),
          north: text(bounds, 'north'),
        },
      ];
    }),
  ) as Record<Capability, Row>;
}

const orNull = (s: string) => (s.trim() === '' ? null : s.trim());

/** Anything that is not a number is sent as typed, so the API refuses it and names the field. */
function numberOr(pattern: RegExp, typed: string): number | string | null {
  const value = orNull(typed);
  return value !== null && pattern.test(value) ? Number(value) : value;
}

const WHOLE = /^\d+$/;
const DECIMAL = /^-?\d+(\.\d+)?$/;

export function toValue(rows: Record<Capability, Row>): JsonObject {
  return Object.fromEntries(
    CAPABILITIES.map((c) => {
      const r = rows[c];
      const tiles = () => ({
        urlTemplate: orNull(r.urlTemplate),
        vectorStyleUrl: orNull(r.vectorStyleUrl),
        design: r.design,
        minZoom: numberOr(WHOLE, r.minZoom),
        maxZoom: numberOr(WHOLE, r.maxZoom),
        // All four empty: not stated. A partly filled box is sent, and refused.
        bounds: BOUND_FIELDS.every((side) => orNull(r[side]) === null)
          ? null
          : Object.fromEntries(BOUND_FIELDS.map((side) => [side, numberOr(DECIMAL, r[side])])),
      });
      return [
        c,
        {
          provider: orNull(r.provider),
          enabled: r.enabled,
          attribution: orNull(r.attribution),
          cacheTtlSeconds: numberOr(WHOLE, r.cacheTtlSeconds),
          ...(c === 'tiles' ? tiles() : {}),
        },
      ];
    }),
  );
}
