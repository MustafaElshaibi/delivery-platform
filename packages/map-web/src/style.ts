import type { StyleSpecification } from 'maplibre-gl';
import { GROUND } from './palette';
import type { MapLocale, MapTheme, MapTiles } from './types';

export interface LoadedStyle {
  style: StyleSpecification;
  /** The map can write names (it has fonts). */
  labels: boolean;
  /** `none`: no map under our own shapes; everything still works. */
  source: 'vector' | 'raster' | 'none';
}

const styled = (address: string, theme: MapTheme, locale: MapLocale) =>
  address.replaceAll('{style}', `${theme}-${locale}`);

/** Our styles link relative to themselves, so that one build works on every domain. */
export function resolveStyle(style: StyleSpecification, address: string): StyleSpecification {
  const base = new URL('.', address).href;
  const absolute = (link: string) => (/^[a-z]+:\/\//i.test(link) ? link : base + link);
  return {
    ...style,
    ...(style.glyphs ? { glyphs: absolute(style.glyphs) } : {}),
    sources: Object.fromEntries(
      Object.entries(style.sources).map(([id, source]) => {
        const url = 'url' in source && typeof source.url === 'string' ? source.url : null;
        if (url === null) return [id, source];
        const file = url.startsWith('pmtiles://') ? url.slice('pmtiles://'.length) : null;
        return [
          id,
          { ...source, url: file === null ? absolute(url) : `pmtiles://${absolute(file)}` },
        ];
      }),
    ) as StyleSpecification['sources'],
  };
}

export function rasterStyle(tiles: MapTiles, theme: MapTheme, locale: MapLocale): LoadedStyle {
  const address = tiles.styledUrlTemplate
    ? styled(tiles.styledUrlTemplate, theme, locale)
    : tiles.urlTemplate!;
  const box = tiles.bounds;
  return {
    source: 'raster',
    labels: false,
    style: {
      version: 8,
      sources: {
        city: {
          type: 'raster',
          tiles: [address],
          tileSize: 256,
          ...(tiles.minZoom === null ? {} : { minzoom: tiles.minZoom }),
          ...(tiles.maxZoom === null ? {} : { maxzoom: tiles.maxZoom }),
          ...(box ? { bounds: [box.west, box.south, box.east, box.north] } : {}),
          ...(tiles.attribution ? { attribution: escapeHtml(tiles.attribution) } : {}),
        },
      },
      layers: [
        { id: 'ground', type: 'background', paint: { 'background-color': GROUND[theme] } },
        { id: 'city', type: 'raster', source: 'city' },
      ],
    },
  };
}

export const emptyStyle = (theme: MapTheme): LoadedStyle => ({
  source: 'none',
  labels: false,
  style: {
    version: 8,
    sources: {},
    layers: [{ id: 'ground', type: 'background', paint: { 'background-color': GROUND[theme] } }],
  },
});

/** MapLibre puts an attribution into the page as HTML; this one is typed by staff. */
export const escapeHtml = (text: string) =>
  text.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** The vector map, else the picture tiles, else no map: a map server must not break a page. */
export async function loadStyle(
  tiles: MapTiles | null,
  theme: MapTheme,
  locale: MapLocale,
): Promise<LoadedStyle> {
  if (!tiles?.enabled) return emptyStyle(theme);
  if (tiles.vectorStyleUrl) {
    const address = styled(tiles.vectorStyleUrl, theme, locale);
    try {
      const reply = await fetch(address, {
        credentials: 'omit',
        referrerPolicy: 'no-referrer',
        signal: AbortSignal.timeout(8000),
      });
      if (reply.ok) {
        const style = resolveStyle((await reply.json()) as StyleSpecification, address);
        for (const source of Object.values(style.sources)) {
          if (tiles.attribution && 'attribution' in source) {
            source.attribution = escapeHtml(tiles.attribution);
          }
        }
        return { source: 'vector', labels: Boolean(style.glyphs), style };
      }
    } catch {
      // Not reachable: the picture tiles next.
    }
  }
  return tiles.urlTemplate ? rasterStyle(tiles, theme, locale) : emptyStyle(theme);
}
