import Stripe from 'stripe';

/**
 * A thin, SDK-free view over the Stripe calls S2 uses (ADR-0036 §10). Its only production
 * implementation wraps the official `stripe` package; tests inject a deterministic stub.
 * Errors are normalised to {@link StripeGatewayError}: the SDK's messages can echo key fragments,
 * so they never leave this file.
 */
export interface StripeSessionView {
  readonly id: string;
  readonly url: string | null;
  readonly status: 'open' | 'complete' | 'expired' | string;
  readonly paymentStatus: 'paid' | 'unpaid' | 'no_payment_required' | string;
  /** Epoch seconds. */
  readonly expiresAt: number;
  readonly livemode: boolean;
  readonly amountTotal: number | null;
  readonly currency: string | null;
  readonly paymentIntentId: string | null;
  readonly metadata: Readonly<Record<string, string>>;
}

export interface StripePaymentIntentView {
  readonly id: string;
  readonly status: string;
  readonly amount: number;
  readonly amountReceived: number;
  readonly currency: string;
  readonly livemode: boolean;
  readonly metadata: Readonly<Record<string, string>>;
  /** From the expanded balance transaction; absent until Stripe has booked it. */
  readonly fee?: { readonly amount: number; readonly currency: string };
}

export interface StripeCreateSessionParams {
  readonly idempotencyKey: string;
  readonly amount: number;
  /** Lowercase ISO code. */
  readonly currency: string;
  readonly clientReferenceId: string;
  readonly successUrl: string;
  readonly cancelUrl: string;
  readonly expiresAt: number;
  readonly metadata: Readonly<Record<string, string>>;
}

export type StripeErrorKind =
  | 'connection' // network failure or timeout: the outcome is unknown
  | 'server' // 5xx: the outcome is unknown
  | 'rate_limit'
  | 'authentication'
  | 'idempotency' // same key, different parameters
  | 'invalid_request' // 4xx: Stripe refused (e.g. expiring a completed session)
  | 'unknown';

export class StripeGatewayError extends Error {
  constructor(
    readonly kind: StripeErrorKind,
    readonly code: string | null,
    readonly statusCode: number | null,
  ) {
    super(`STRIPE_${kind.toUpperCase()}`);
    this.name = 'StripeGatewayError';
  }
}

export interface StripeGateway {
  createCheckoutSession(params: StripeCreateSessionParams): Promise<StripeSessionView>;
  retrieveCheckoutSession(id: string): Promise<StripeSessionView>;
  expireCheckoutSession(id: string, idempotencyKey: string): Promise<StripeSessionView>;
  retrievePaymentIntent(id: string): Promise<StripePaymentIntentView>;
  /** PaymentIntents carrying `metadata.attempt_id` (Search API: eventually consistent). */
  searchPaymentIntentsByAttempt(attemptId: string): Promise<StripePaymentIntentView[]>;
  /** Open or recent sessions whose `metadata.attempt_id` matches (a session has no PI until paid). */
  findSessionsByAttempt(
    attemptId: string,
    createdAfter: Date,
  ): Promise<{ sessions: StripeSessionView[]; exhaustive: boolean }>;
}

const SESSION_LIST_PAGE = 100;
const SESSION_LIST_MAX_PAGES = 5;

function sessionView(s: Stripe.Checkout.Session): StripeSessionView {
  const pi = s.payment_intent;
  return {
    id: s.id,
    url: s.url ?? null,
    status: s.status ?? 'open',
    paymentStatus: s.payment_status,
    expiresAt: s.expires_at,
    livemode: s.livemode,
    amountTotal: s.amount_total,
    currency: s.currency,
    paymentIntentId: typeof pi === 'string' ? pi : (pi?.id ?? null),
    metadata: { ...(s.metadata ?? {}) },
  };
}

function intentView(p: Stripe.PaymentIntent): StripePaymentIntentView {
  const charge = p.latest_charge;
  const bt = charge && typeof charge !== 'string' ? charge.balance_transaction : null;
  return {
    id: p.id,
    status: p.status,
    amount: p.amount,
    amountReceived: p.amount_received,
    currency: p.currency,
    livemode: p.livemode,
    metadata: { ...(p.metadata ?? {}) },
    ...(bt && typeof bt !== 'string' ? { fee: { amount: bt.fee, currency: bt.currency } } : {}),
  };
}

function normalise(error: unknown): StripeGatewayError {
  const e = error as { type?: string; code?: string; statusCode?: number } | null;
  const code = typeof e?.code === 'string' ? e.code : null;
  const status = typeof e?.statusCode === 'number' ? e.statusCode : null;
  switch (e?.type) {
    case 'StripeConnectionError':
      return new StripeGatewayError('connection', code, status);
    case 'StripeAPIError':
      return new StripeGatewayError('server', code, status);
    case 'StripeRateLimitError':
      return new StripeGatewayError('rate_limit', code, status);
    case 'StripeAuthenticationError':
    case 'StripePermissionError':
      return new StripeGatewayError('authentication', code, status);
    case 'StripeIdempotencyError':
      return new StripeGatewayError('idempotency', code, status);
    case 'StripeInvalidRequestError':
    case 'StripeCardError':
      return new StripeGatewayError('invalid_request', code, status);
    default:
      return new StripeGatewayError(
        status !== null && status >= 500 ? 'server' : 'unknown',
        code,
        status,
      );
  }
}

export interface StripeSdkGatewayOptions {
  readonly timeoutMs?: number;
  /** Test seam for the SDK's HTTP layer. */
  readonly httpClient?: NonNullable<ConstructorParameters<typeof Stripe>[1]>['httpClient'];
}

/** The production gateway: the official SDK, no automatic retries (the service owns retry policy). */
export function createStripeGateway(
  secretKey: string,
  options: StripeSdkGatewayOptions = {},
): StripeGateway {
  const stripe = new Stripe(secretKey, {
    timeout: options.timeoutMs ?? 15_000,
    maxNetworkRetries: 0,
    telemetry: false,
    ...(options.httpClient ? { httpClient: options.httpClient } : {}),
  });
  const guard = async <T>(call: () => Promise<T>): Promise<T> => {
    try {
      return await call();
    } catch (error) {
      throw normalise(error);
    }
  };
  return {
    createCheckoutSession: (p) =>
      guard(async () =>
        sessionView(
          await stripe.checkout.sessions.create(
            {
              mode: 'payment',
              ui_mode: 'hosted_page',
              allowed_payment_method_types: ['card'],
              client_reference_id: p.clientReferenceId,
              success_url: p.successUrl,
              cancel_url: p.cancelUrl,
              expires_at: p.expiresAt,
              metadata: { ...p.metadata },
              payment_intent_data: { metadata: { ...p.metadata } },
              line_items: [
                {
                  quantity: 1,
                  price_data: {
                    currency: p.currency,
                    unit_amount: p.amount,
                    product_data: { name: 'Order payment' },
                  },
                },
              ],
            },
            { idempotencyKey: p.idempotencyKey },
          ),
        ),
      ),
    retrieveCheckoutSession: (id) =>
      guard(async () => sessionView(await stripe.checkout.sessions.retrieve(id))),
    expireCheckoutSession: (id, idempotencyKey) =>
      guard(async () =>
        sessionView(await stripe.checkout.sessions.expire(id, {}, { idempotencyKey })),
      ),
    retrievePaymentIntent: (id) =>
      guard(async () =>
        intentView(
          await stripe.paymentIntents.retrieve(id, {
            expand: ['latest_charge.balance_transaction'],
          }),
        ),
      ),
    searchPaymentIntentsByAttempt: (attemptId) =>
      guard(async () => {
        const found = await stripe.paymentIntents.search({
          query: `metadata['attempt_id']:'${attemptId.replace(/[^A-Za-z0-9-]/g, '')}'`,
          expand: ['data.latest_charge.balance_transaction'],
          limit: 10,
        });
        return found.data.map(intentView);
      }),
    findSessionsByAttempt: (attemptId, createdAfter) =>
      guard(async () => {
        const sessions: StripeSessionView[] = [];
        let seen = 0;
        let exhaustive = true;
        for await (const s of stripe.checkout.sessions.list({
          created: { gte: Math.floor(createdAfter.getTime() / 1000) },
          limit: SESSION_LIST_PAGE,
        })) {
          if (seen >= SESSION_LIST_PAGE * SESSION_LIST_MAX_PAGES) {
            exhaustive = false;
            break;
          }
          seen += 1;
          if (s.metadata?.['attempt_id'] === attemptId) sessions.push(sessionView(s));
        }
        return { sessions, exhaustive };
      }),
  };
}
