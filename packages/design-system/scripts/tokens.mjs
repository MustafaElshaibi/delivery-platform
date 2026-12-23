import { readFileSync } from 'node:fs';

/** Reads tokens.json and resolves `{ramp.step}` references. */
export function loadTokens(url = new URL('../tokens/tokens.json', import.meta.url)) {
  return JSON.parse(readFileSync(url, 'utf8'));
}

export function resolve(tokens, value) {
  const ref = /^\{(\w+)\.(\w+)\}$/.exec(value);
  if (!ref) return value;
  const found = tokens.color[ref[1]]?.[ref[2]];
  if (!found) throw new Error(`Unknown colour reference ${value}`);
  return found;
}

/** WCAG 2 contrast ratio of two #RRGGBB colours. */
export function contrast(a, b) {
  const luminance = (hex) => {
    const [r, g, bl] = [1, 3, 5].map((i) => {
      const c = parseInt(hex.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r + 0.7152 * g + 0.0722 * bl;
  };
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}
