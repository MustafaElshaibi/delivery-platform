/**
 * The order number (T-ORDER-015, ADR-0050): eight digits, assigned by the database. It is the
 * reference people read out; it is not a secret and never grants access.
 */
export const orderNumberText = (value: number): string => String(value);

/** Arabic-Indic and Extended Arabic-Indic digits as ASCII, without invisible direction marks. */
export const asciiSearchText = (value: string): string =>
  value
    .replace(/[\u200e\u200f\u061c\u2066-\u2069]/g, '')
    .replace(/[\u0660-\u0669\u06f0-\u06f9]/g, (d) =>
      String(d.charCodeAt(0) - (d.charCodeAt(0) >= 0x06f0 ? 0x06f0 : 0x0660)),
    )
    .trim();

/** The number a search asks for, with or without a leading '#'; null when it is not one. */
export function parseOrderNumber(input: string): number | null {
  const digits = asciiSearchText(input).replace(/^#\s*/, '');
  return /^[1-9]\d{7}$/.test(digits) ? Number(digits) : null;
}
