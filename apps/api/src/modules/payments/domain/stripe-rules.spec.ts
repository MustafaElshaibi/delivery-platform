import {
  clampSessionExpiry,
  fromStripeAmount,
  stripeUsageRefusal,
  toStripeAmount,
} from './stripe-rules.js';

describe('stripe amount conversion', () => {
  it('converts supported currencies at their exponent', () => {
    expect(toStripeAmount(1050n, 'USD')).toBe(1050); // 2 digits
    expect(toStripeAmount(500n, 'jpy')).toBe(500); // 0 digits
    expect(toStripeAmount(12340n, 'KWD')).toBe(12340); // 3 digits, ends in 0
    expect(fromStripeAmount(1050, 'USD')).toBe(1050n);
    expect(toStripeAmount(309950n, 'YER')).toBe(309950); // 3,099.50 rials: 2 digits, as ours
    expect(fromStripeAmount(309950, 'yer')).toBe(309950n);
  });
  it('refuses a three-decimal amount not ending in 0, and unverified currencies', () => {
    expect(toStripeAmount(12345n, 'KWD')).toBeNull();
    expect(toStripeAmount(1000n, 'XXX')).toBeNull();
    expect(fromStripeAmount(1000, 'XXX')).toBeNull();
  });
  it('refuses non-positive and unsafe amounts', () => {
    expect(toStripeAmount(0n, 'USD')).toBeNull();
    expect(toStripeAmount(-1n, 'USD')).toBeNull();
    expect(toStripeAmount(BigInt(Number.MAX_SAFE_INTEGER) + 1n, 'USD')).toBeNull();
    expect(fromStripeAmount(1.5, 'USD')).toBeNull();
    expect(fromStripeAmount(null, 'USD')).toBeNull();
  });
});

describe('session expiry clamp', () => {
  const now = new Date('2026-12-11T10:00:00Z');
  const sec = (d: Date) => Math.floor(d.getTime() / 1000);
  it('raises a too-near deadline to Stripe minimum and lowers a far one to the maximum', () => {
    expect(clampSessionExpiry(now, new Date(now.getTime() + 5 * 60_000))).toBe(
      sec(now) + 30 * 60 + 60,
    );
    expect(clampSessionExpiry(now, new Date(now.getTime() + 72 * 3600_000))).toBe(
      sec(now) + 24 * 3600 - 60,
    );
    expect(clampSessionExpiry(now, new Date(now.getTime() + 2 * 3600_000))).toBe(
      sec(now) + 2 * 3600,
    );
    expect(clampSessionExpiry(now, undefined)).toBe(sec(now) + 24 * 3600 - 60);
  });
});

describe('stripe test-mode guard', () => {
  const base = { configMode: 'SANDBOX', nodeEnv: 'test', productionEnabled: false };
  it('allows SANDBOX with an sk_test_ key', () => {
    expect(stripeUsageRefusal({ ...base, secretKey: 'sk_test_abcdefghijk' })).toBeNull();
  });
  it('refuses PRODUCTION mode, live keys and restricted/unknown keys', () => {
    expect(stripeUsageRefusal({ ...base, configMode: 'PRODUCTION' })).toBe(
      'STRIPE_PRODUCTION_MODE_REFUSED',
    );
    expect(stripeUsageRefusal({ ...base, secretKey: 'sk_live_abcdefghijk' })).toBe(
      'STRIPE_TEST_KEY_REQUIRED',
    );
    expect(stripeUsageRefusal({ ...base, secretKey: 'rk_test_abcdefghijk' })).toBe(
      'STRIPE_TEST_KEY_REQUIRED',
    );
    expect(stripeUsageRefusal({ ...base, secretKey: 'sk_test_' })).toBe('STRIPE_TEST_KEY_REQUIRED');
  });
  it('needs PAYMENTS_PRODUCTION_ENABLED when the process runs in production', () => {
    expect(stripeUsageRefusal({ ...base, nodeEnv: 'production' })).toBe(
      'STRIPE_PRODUCTION_DISABLED',
    );
    expect(
      stripeUsageRefusal({ ...base, nodeEnv: 'production', productionEnabled: true }),
    ).toBeNull();
  });
});
