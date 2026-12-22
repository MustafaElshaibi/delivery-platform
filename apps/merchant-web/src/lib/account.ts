/** Helpers of the account security page. */

/** The field a refused password change points at; `form` for everything else. */
export function passwordErrorField(code: string): 'current' | 'new' | 'form' {
  if (code === 'INVALID_CREDENTIALS') return 'current';
  if (code === 'WEAK_PASSWORD') return 'new';
  return 'form';
}

const BROWSERS: [RegExp, string][] = [
  [/Edg(e|A|iOS)?\//, 'Edge'],
  [/OPR\//, 'Opera'],
  [/SamsungBrowser\//, 'Samsung Internet'],
  [/(Firefox|FxiOS)\//, 'Firefox'],
  [/(Chrome|CriOS)\//, 'Chrome'],
  [/Safari\//, 'Safari'],
];

const PLATFORMS: [RegExp, string][] = [
  [/Android/i, 'Android'],
  [/iPhone|iPad|iPod|\biOS\b/, 'iOS'],
  [/Windows/, 'Windows'],
  [/Mac OS X|Macintosh/, 'macOS'],
  [/CrOS/, 'ChromeOS'],
  [/Linux/, 'Linux'],
];

/**
 * A coarse label of a session's device: the browser and the platform, without versions or
 * models, so it helps recognise a session and identifies nobody.
 */
export function deviceLabel(userAgent: string | null): string | null {
  if (!userAgent) return null;
  const match = (table: [RegExp, string][]) => table.find(([re]) => re.test(userAgent))?.[1];
  const parts = [match(BROWSERS), match(PLATFORMS)].filter(Boolean);
  return parts.length > 0 ? parts.join(' · ') : null;
}
