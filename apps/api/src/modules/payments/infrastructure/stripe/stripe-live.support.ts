/**
 * Helpers of the live Stripe TEST-mode suites (T-PAYMENT-007, docs/integrations.md). Test code:
 * nothing in the application imports it.
 */
import https from 'node:https';
import Stripe from 'stripe';

/** The key of a live run; suites are skipped without a test-mode key. */
export function liveStripeKey(): string | null {
  const key = process.env['STRIPE_TEST_SECRET_KEY'];
  return key?.startsWith('sk_test_') ? key : null;
}

/**
 * The SDK's HTTP client for a live run. The SDK ignores `HTTPS_PROXY`; where one is set (a CI or
 * cloud machine behind a proxy) Node's own agent support is used. Production is unchanged.
 */
export function liveHttpClient() {
  const options: https.AgentOptions & { proxyEnv: NodeJS.ProcessEnv } = { proxyEnv: process.env };
  return Stripe.createNodeHttpClient(new https.Agent(options));
}

/** A direct SDK client, for what a suite must set up itself (the adapter cannot pay a session). */
export function liveStripeClient(key: string) {
  return new Stripe(key, { maxNetworkRetries: 2, telemetry: false, httpClient: liveHttpClient() });
}

/** Nothing is created unless the account answers in test mode. */
export async function assertTestAccount(stripe: InstanceType<typeof Stripe>): Promise<void> {
  const balance = await stripe.balance.retrieve();
  if (balance.livemode !== false) throw new Error('STRIPE_LIVEMODE: refusing to run');
}

/** Repeats a read until it gives a value: Stripe books fees, events and search hits late. */
export async function eventually<T>(
  read: () => Promise<T | null | undefined>,
  timeoutMs = 45_000,
): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const value = await read();
    if (value !== null && value !== undefined) return value;
    if (Date.now() > until) throw new Error('Timed out waiting for Stripe');
    await new Promise((resolve) => setTimeout(resolve, 1500));
  }
}
