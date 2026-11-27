/**
 * Exact conversion between minor units (the API's digit strings) and what staff type, using the
 * currency's minor-unit digits (D-003a: 0, 2 or 3). No floating point.
 */
import { toAsciiDigits } from './digits';

/** "1234567" with exponent 2 → "12,345.67". */
export function formatMinor(minor: string, exponent: number): string {
  const negative = minor.startsWith('-');
  const digits = (negative ? minor.slice(1) : minor).padStart(exponent + 1, '0');
  const whole = digits.slice(0, digits.length - exponent) || '0';
  const fraction = exponent > 0 ? digits.slice(digits.length - exponent) : '';
  const grouped = whole.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
  return `${negative ? '-' : ''}${grouped}${fraction ? `.${fraction}` : ''}`;
}

/**
 * "12,345.6" with exponent 2 → "1234560"; null when not a valid non-negative amount. Arabic-Indic
 * digits and separators are accepted (staff may type with an Arabic keyboard).
 */
export function toMinor(input: string, exponent: number): string | null {
  const clean = toAsciiDigits(input).replace(/[,\s]/g, '');
  const match = /^(\d+)(?:\.(\d*))?$/.exec(clean);
  if (!match) return null;
  const fraction = match[2] ?? '';
  if (fraction.length > exponent) return null;
  const minor = `${match[1]}${fraction.padEnd(exponent, '0')}`.replace(/^0+(?=\d)/, '');
  return minor.length > 16 ? null : minor;
}
