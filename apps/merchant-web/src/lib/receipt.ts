import { formatMoney } from './money';

/** An amount from the API, which is signed only for the cash rounding line. */
export function signedMoney(minor: string, code: string, exponent: number): string {
  const negative = minor.startsWith('-');
  const text = formatMoney(negative ? minor.slice(1) : minor, { code, exponent });
  return negative ? `-${text}` : text;
}

export const isZero = (minor: string): boolean => BigInt(minor) === 0n;
