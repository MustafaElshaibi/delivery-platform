import { WASSEL_BRANDING } from '@dp/api-client';

const channels = (hex: string) => [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16));

/** WCAG relative luminance, 0 (black) to 1 (white). */
function luminance(rgb: number[]): number {
  const [r = 0, g = 0, b = 0] = rgb.map((v) => {
    const c = v / 255;
    return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}

export function contrast(a: string, b: string): number {
  const [hi = 0, lo = 0] = [luminance(channels(a)), luminance(channels(b))].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** `colour` moved towards black or white until it reads (4.6:1) on `ground`. */
function readableOn(colour: string, ground: string, towards: 0 | 255): string {
  for (let step = 0; step <= 20; step++) {
    const mixed = channels(colour).map((v) => Math.round(v + ((towards - v) * step) / 20));
    const hex = `#${mixed.map((v) => v.toString(16).padStart(2, '0')).join('')}`;
    if (contrast(hex, ground) >= 4.6) return hex;
  }
  return towards === 0 ? '#000000' : '#ffffff';
}

/** White page behind the light colour, and the dark theme's card behind the dark one. */
const LIGHT_GROUND = '#ffffff';
const DARK_GROUND = '#231714';

/**
 * The dashboard's own colour in a shade that reads in each theme, or null while the branding has
 * the platform default, which nobody chose (docs/design-system.md, "Dashboard colour").
 */
export function ownColours(primary: string): { light: string; dark: string } | null {
  if (primary.toLowerCase() === WASSEL_BRANDING.colors.primary.toLowerCase()) return null;
  return {
    light: readableOn(primary, LIGHT_GROUND, 0),
    dark: readableOn(primary, DARK_GROUND, 255),
  };
}
