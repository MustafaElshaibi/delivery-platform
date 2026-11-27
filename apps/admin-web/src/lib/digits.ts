/**
 * Arabic-Indic (٠–٩) and Persian (۰–۹) digits → ASCII, and the Arabic decimal separator (٫) and
 * thousands separator (٬) → "." and ",". Staff may type with an Arabic keyboard; the API and every
 * parser here take ASCII only (the phone apps do the same).
 */
export function toAsciiDigits(input: string): string {
  return input
    .replace(/[٠-٩]/g, (d) => String(d.charCodeAt(0) - 0x0660))
    .replace(/[۰-۹]/g, (d) => String(d.charCodeAt(0) - 0x06f0))
    .replace(/٫/g, '.')
    .replace(/٬/g, ',');
}
