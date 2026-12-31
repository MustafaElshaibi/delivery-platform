import { describe, expect, it } from 'vitest';
import { stripeKeyProblem, stripeWebhookPath } from '../../src/lib/stripe-keys';

const signing = `whsec_${'a'.repeat(24)}`;

describe('stripe keys', () => {
  it('accepts a test key with a signing secret', () => {
    expect(stripeKeyProblem('sk_test_abcdefghijk', signing)).toBeNull();
  });
  it('refuses live keys before anything is sent', () => {
    expect(stripeKeyProblem('sk_live_abcdefghijk', signing)).toBe('LIVE_KEY');
    expect(stripeKeyProblem('rk_live_abcdefghijk', signing)).toBe('LIVE_KEY');
  });
  it('names the value that is wrong', () => {
    expect(stripeKeyProblem('pk_test_abcdefghijk', signing)).toBe('SECRET_KEY');
    expect(stripeKeyProblem('', signing)).toBe('SECRET_KEY');
    expect(stripeKeyProblem('sk_test_abcdefghijk', 'whsec_short')).toBe('SIGNING_SECRET');
    expect(stripeKeyProblem('sk_test_abcdefghijk', '')).toBe('SIGNING_SECRET');
  });
  it('builds the address the API listens on', () => {
    expect(stripeWebhookPath('id-1')).toBe('/api/v1/payments/webhooks/stripe/id-1');
  });
});
