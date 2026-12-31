/**
 * Pure Stripe rules (S2, ADR-0036 §12): currency exponents, session expiry range and the
 * test-mode guards. No SDK import: the domain stays provider-SDK free.
 */

/**
 * Minor-unit exponents we trust for Stripe amounts. Anything absent is UNSUPPORTED (no fallback
 * route). YER: listed as a presentment currency and not among the zero-decimal or special ones
 * (docs.stripe.com/currencies, read 2026-12-28), so two decimals like ours. Which currencies an
 * account may charge still depends on its country. Three-decimal currencies need the amount to
 * end in 0 on Stripe.
 */
const EXPONENTS: Readonly<Record<string, number>> = {
  USD: 2,
  EUR: 2,
  GBP: 2,
  AED: 2,
  SAR: 2,
  YER: 2,
  JPY: 0,
  KRW: 0,
  BHD: 3,
  KWD: 3,
  OMR: 3,
};

export function stripeExponent(currency: string): number | null {
  const e = EXPONENTS[currency.toUpperCase()];
  return e === undefined ? null : e;
}

/** Our minor units → Stripe's integer amount; null when the currency or amount is unsupported. */
export function toStripeAmount(amountMinor: bigint, currency: string): number | null {
  const exponent = stripeExponent(currency);
  if (exponent === null || amountMinor <= 0n || amountMinor > BigInt(Number.MAX_SAFE_INTEGER)) {
    return null;
  }
  // Our minor unit for these currencies has the same exponent as Stripe's (ISO 4217), except the
  // three-decimal ones, where Stripe requires a multiple of 10 (the last digit must be 0).
  if (exponent === 3 && amountMinor % 10n !== 0n) return null;
  return Number(amountMinor);
}

/** Stripe's integer amount → our minor units; null when it is not a safe positive integer. */
export function fromStripeAmount(
  amount: number | null | undefined,
  currency: string,
): bigint | null {
  if (stripeExponent(currency) === null) return null;
  if (amount === null || amount === undefined || !Number.isSafeInteger(amount) || amount < 0) {
    return null;
  }
  return BigInt(amount);
}

/** Checkout Session `expires_at` range, from Stripe's docs: 30 minutes to 24 hours. */
export const STRIPE_SESSION_MIN_SECONDS = 30 * 60;
export const STRIPE_SESSION_MAX_SECONDS = 24 * 3600;
/** Safety margin against clock skew, so Stripe never rejects the value as out of range. */
const MARGIN_SECONDS = 60;
/**
 * The same above the minimum. Wider, because a replay sends the value of the first call: if that
 * call never reached Stripe, the replay is accepted only while the value is still 30 minutes away.
 */
const MIN_MARGIN_SECONDS = 5 * 60;

/**
 * The `expires_at` (epoch seconds) to send: the payment deadline clamped to Stripe's range.
 * `basis` is when the attempt was created, so every replay of one create sends the same value
 * (Stripe refuses a reused idempotency key with different parameters).
 */
export function clampSessionExpiry(basis: Date, deadline: Date | undefined): number {
  const basisSec = Math.floor(basis.getTime() / 1000);
  const min = basisSec + STRIPE_SESSION_MIN_SECONDS + MIN_MARGIN_SECONDS;
  const max = basisSec + STRIPE_SESSION_MAX_SECONDS - MARGIN_SECONDS;
  if (!deadline) return max;
  return Math.min(max, Math.max(min, Math.floor(deadline.getTime() / 1000)));
}

export const STRIPE_TEST_KEY_PREFIX = 'sk_test_';

export function isStripeTestSecretKey(key: unknown): key is string {
  return typeof key === 'string' && key.startsWith(STRIPE_TEST_KEY_PREFIX) && key.length > 12;
}

export type StripeUsageRefusal =
  'STRIPE_PRODUCTION_MODE_REFUSED' | 'STRIPE_PRODUCTION_DISABLED' | 'STRIPE_TEST_KEY_REQUIRED';

/** Why Stripe must not be used right now (null = allowed). Test mode only. */
export function stripeUsageRefusal(input: {
  configMode: string;
  nodeEnv: string;
  productionEnabled: boolean;
  secretKey?: unknown;
}): StripeUsageRefusal | null {
  if (input.configMode !== 'SANDBOX') return 'STRIPE_PRODUCTION_MODE_REFUSED';
  if (input.nodeEnv === 'production' && !input.productionEnabled) {
    return 'STRIPE_PRODUCTION_DISABLED';
  }
  if (input.secretKey !== undefined && !isStripeTestSecretKey(input.secretKey)) {
    return 'STRIPE_TEST_KEY_REQUIRED';
  }
  return null;
}
