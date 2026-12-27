import type { AreaTone, MapTheme, PinTone } from './types';

/**
 * Colours of what we draw on the map, from the design tokens (flame, plum, leaf, honey, sky, clay).
 * They are fixed values: a map layer cannot read CSS variables. The base map stays quiet
 * (deploy/maps/style/generate.mjs), so these are the strongest marks on the screen.
 */
export const PIN: Record<PinTone, { fill: string; glyph: string; ring: string }> = {
  free: { fill: '#0a7442', glyph: '#ffffff', ring: '#ffffff' },
  offered: { fill: '#ffc629', glyph: '#411517', ring: '#ffffff' },
  busy: { fill: '#d13b00', glyph: '#ffffff', ring: '#ffffff' },
  stale: { fill: '#fbf7f2', glyph: '#665349', ring: '#7f6d62' },
  store: { fill: '#411517', glyph: '#ffffff', ring: '#ffffff' },
  paused: { fill: '#7f6d62', glyph: '#ffffff', ring: '#ffffff' },
  customer: { fill: '#0a669c', glyph: '#ffffff', ring: '#ffffff' },
  alert: { fill: '#b3123a', glyph: '#ffffff', ring: '#ffffff' },
};

export const AREA: Record<
  MapTheme,
  Record<AreaTone, { fill: string; opacity: number; line: string; width: number }>
> = {
  light: {
    zone: { fill: '#ff5a00', opacity: 0.04, line: '#d13b00', width: 1.6 },
    served: { fill: '#12a05b', opacity: 0.14, line: '#0a7442', width: 1.8 },
    inactive: { fill: '#7f6d62', opacity: 0.08, line: '#7f6d62', width: 1.2 },
    selected: { fill: '#ff5a00', opacity: 0.2, line: '#ab3601', width: 3 },
    neighbour: { fill: '#1194db', opacity: 0.07, line: '#0a669c', width: 1.4 },
  },
  dark: {
    zone: { fill: '#ff8142', opacity: 0.05, line: '#ff8142', width: 1.6 },
    served: { fill: '#6fd79b', opacity: 0.14, line: '#6fd79b', width: 1.8 },
    inactive: { fill: '#ac9a8c', opacity: 0.08, line: '#ac9a8c', width: 1.2 },
    selected: { fill: '#ff8142', opacity: 0.24, line: '#ffa377', width: 3 },
    neighbour: { fill: '#7cc8f8', opacity: 0.08, line: '#7cc8f8', width: 1.4 },
  },
};

export const ROUTE = {
  light: { line: '#d13b00', casing: '#ffffff' },
  dark: { line: '#ff8142', casing: '#170e0c' },
} satisfies Record<MapTheme, { line: string; casing: string }>;

export const LABEL = {
  light: { text: '#43302c', halo: '#fffaf3' },
  dark: { text: '#f3e9df', halo: '#170e0c' },
} satisfies Record<MapTheme, { text: string; halo: string }>;

export const GROUND: Record<MapTheme, string> = { light: '#f8f3eb', dark: '#1f1614' };
