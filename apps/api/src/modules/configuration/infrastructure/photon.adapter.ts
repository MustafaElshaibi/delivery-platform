import { z } from 'zod';
import type { GeocodedPlace, GeocodeOptions, MapPoint, PlaceKind } from '../domain/map-ports.js';
import { getJson } from './map-http.js';

/**
 * Our own Photon server (ADR-0053). A result only helps to find the place on the map: the point
 * the customer confirms stays the delivery location.
 */

const text = z.string().optional();
const feature = z.object({
  geometry: z.object({
    coordinates: z.tuple([z.number().min(-180).max(180), z.number().min(-90).max(90)]),
  }),
  properties: z.object({
    name: text,
    street: text,
    housenumber: text,
    locality: text,
    district: text,
    city: text,
    state: text,
    osm_key: text,
  }),
});
type Feature = z.infer<typeof feature>;
const reply = z.object({ features: z.array(z.unknown()) });

function kindOf(key: string | undefined): PlaceKind {
  if (key === 'highway') return 'STREET';
  return key === 'place' || key === 'boundary' || key === 'landuse' ? 'AREA' : 'PLACE';
}

/** Null for a result with nothing to call it by. */
export function toPlace(
  { geometry, properties: p }: Feature,
  language: 'ar' | 'en',
): GeocodedPlace | null {
  const address = [p.street, p.housenumber].filter(Boolean).join(' ');
  const label = p.name ?? address;
  if (!label) return null;
  const around = [p.name ? address : '', p.locality ?? p.district, p.city, p.state].filter(
    (part, i, all): part is string => !!part && part !== label && all.indexOf(part) === i,
  );
  return {
    point: { lat: geometry.coordinates[1], lng: geometry.coordinates[0] },
    label,
    detail: around.join(language === 'ar' ? '، ' : ', ') || null,
    kind: kindOf(p.osm_key),
  };
}

/** One malformed feature is left out; it does not cost the others. */
function places(body: unknown, language: 'ar' | 'en'): GeocodedPlace[] {
  return reply.parse(body).features.flatMap((f) => {
    const parsed = feature.safeParse(f);
    return (parsed.success && toPlace(parsed.data, language)) || [];
  });
}

export const photonAdapter = {
  async geocode(base: string, query: string, o: GeocodeOptions): Promise<GeocodedPlace[]> {
    const found = places(
      await getJson(base, '/api', {
        q: query,
        lang: o.language,
        limit: String(o.limit),
        ...(o.near ? { lat: String(o.near.lat), lon: String(o.near.lng) } : {}),
        ...(o.within
          ? { bbox: [o.within.west, o.within.south, o.within.east, o.within.north].join(',') }
          : {}),
      }),
      o.language,
    );
    // Photon lists every segment of a long street: one line per name and neighbourhood is enough.
    const seen = new Set<string>();
    return found.filter((p) => {
      const key = `${p.label}|${p.detail}`;
      return !seen.has(key) && seen.add(key);
    });
  },

  async reverseGeocode(
    base: string,
    point: MapPoint,
    language: 'ar' | 'en',
  ): Promise<GeocodedPlace | null> {
    const body = await getJson(base, '/reverse', {
      lat: String(point.lat),
      lon: String(point.lng),
      lang: language,
      limit: '1',
    });
    return places(body, language)[0] ?? null;
  },
};
