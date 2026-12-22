import type { Price } from './delivery.js';

/** As stored: a plain decimal, at most 12 whole and 10 fraction digits (also a database CHECK). */
const DECIMAL = /^-?[0-9]{1,12}(\.[0-9]{1,10})?$/;

/**
 * A provider's price, kept as the exact text it sent. Anything that is not a plain decimal string
 * is no price at all: unknown, never zero, and never a floating-point number.
 */
export function readPrice(amount: unknown, currency?: unknown): Price | undefined {
  if (typeof amount !== 'string' || !DECIMAL.test(amount)) return undefined;
  const code = typeof currency === 'string' ? currency.trim().toUpperCase() : '';
  return { amount, currency: /^[A-Z]{3}$/.test(code) ? code : null };
}

/** Exact sum of decimal strings (the parts of one message); undefined if any part has none. */
export function sumPrices(amounts: readonly unknown[]): Price | undefined {
  const prices = amounts.map((a) => readPrice(a));
  if (prices.length === 0 || prices.some((p) => p === undefined)) return undefined;
  const parts = (prices as Price[]).map((p) => p.amount.split('.'));
  const scale = Math.max(...parts.map(([, fraction = '']) => fraction.length));
  const total = parts.reduce(
    (sum, [whole, fraction = '']) => sum + BigInt(`${whole}${fraction.padEnd(scale, '0')}`),
    0n,
  );
  const digits = (total < 0n ? -total : total).toString().padStart(scale + 1, '0');
  const sign = total < 0n ? '-' : '';
  const text = scale ? `${digits.slice(0, -scale)}.${digits.slice(-scale)}` : digits;
  return readPrice(`${sign}${text}`);
}
