/**
 * Display and entry helpers for amounts. The API stores and computes money as integer minor units
 * (BIGINT, decimal strings on the wire). This file only converts between that string and what a
 * person reads or types, using the currency exponent the API reports for the branch (D-004). It
 * uses string and BigInt arithmetic only: never Number or parseFloat, so no rounding can occur.
 * It holds no business rules (no rounding increments, taxes or fees).
 */

import { toAsciiDigits } from './digits';

const MAX_MINOR_DIGITS = 16;

function groupThousands(digits: string): string {
  return digits.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
}

/** "150050" with exponent 2 → "1,500.50". */
export function formatMinor(minor: string, exponent: number): string {
  if (!/^[0-9]+$/.test(minor)) throw new Error(`Not a minor-unit amount: ${minor}`);
  const value = BigInt(minor);
  if (exponent === 0) return groupThousands(value.toString());
  const scale = 10n ** BigInt(exponent);
  const whole = (value / scale).toString();
  const fraction = (value % scale).toString().padStart(exponent, '0');
  return `${groupThousands(whole)}.${fraction}`;
}

/** Amount with its currency code, e.g. "1,500.50 YER". */
export function formatMoney(minor: string, currency: { code: string; exponent: number }): string {
  return `${formatMinor(minor, currency.exponent)} ${currency.code}`.trim();
}

/**
 * What a person typed → minor-unit digit string, or null when it is not a valid amount for this
 * currency (more decimals than the exponent allows, signs, letters, or too large). Thousands
 * separators (",") are accepted and ignored.
 */
export function parseMajor(input: string, exponent: number): string | null {
  const text = toAsciiDigits(input.trim()).split(',').join('');
  const pattern = exponent === 0 ? /^(\d+)$/ : new RegExp(`^(\\d+)(?:\\.(\\d{1,${exponent}}))?$`);
  const match = pattern.exec(text);
  if (!match) return null;
  const whole = match[1] ?? '0';
  const fraction = (match[2] ?? '').padEnd(exponent, '0');
  const minor = BigInt(whole + fraction).toString();
  return minor.length > MAX_MINOR_DIGITS ? null : minor;
}

/** Minor units → the editable text shown in an input (no thousands separators). */
export function minorToInput(minor: string, exponent: number): string {
  return formatMinor(minor, exponent).split(',').join('');
}
