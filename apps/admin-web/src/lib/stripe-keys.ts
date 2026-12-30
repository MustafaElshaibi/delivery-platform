/** What Stripe's two test keys look like. The API checks them again. */
export type StripeKeyProblem = 'LIVE_KEY' | 'SECRET_KEY' | 'SIGNING_SECRET';

/** What is wrong with typed Stripe keys, or null. A live key never leaves the browser. */
export function stripeKeyProblem(
  secretKey: string,
  signingSecret: string,
): StripeKeyProblem | null {
  if (/^(sk|rk)_live_/.test(secretKey)) return 'LIVE_KEY';
  if (!/^sk_test_.{5,}$/.test(secretKey)) return 'SECRET_KEY';
  if (!/^whsec_.{16,}$/.test(signingSecret)) return 'SIGNING_SECRET';
  return null;
}

/** Where Stripe sends its events for one provider, after the public address of the API. */
export const stripeWebhookPath = (configId: string) =>
  `/api/v1/payments/webhooks/stripe/${configId}`;

/** The events the API reads (`stripe-events.ts`). */
export const STRIPE_EVENTS = [
  'checkout.session.completed',
  'checkout.session.expired',
  'payment_intent.succeeded',
  'refund.created',
  'refund.updated',
  'refund.failed',
] as const;
