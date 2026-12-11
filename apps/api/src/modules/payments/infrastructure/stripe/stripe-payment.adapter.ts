import {
  fromStripeAmount,
  clampSessionExpiry,
  stripeUsageRefusal,
  toStripeAmount,
} from '../../domain/stripe-rules.js';
import {
  paymentIdempotencyKey,
  type PaymentAttemptLookup,
  type PaymentEvidenceMetadata,
  type PaymentMutation,
  type PaymentProvider,
  type PaymentProviderOutcome,
  type PaymentStatusRequest,
  type PaymentWebhookOutcome,
  type PaymentWebhookRequest,
} from '../../domain/payment-provider.js';
import {
  StripeGatewayError,
  type StripeGateway,
  type StripePaymentIntentView,
  type StripeSessionView,
} from './stripe-gateway.js';

/** Where the adapter gets the (decrypted, never logged) SANDBOX secret key. */
export interface StripeCredentialSource {
  secretKey(): Promise<string | null>;
}

export interface StripeAdapterSettings {
  readonly nodeEnv: string;
  readonly productionEnabled: boolean;
  readonly now?: () => Date;
}

/**
 * Stripe hosted Checkout, TEST MODE ONLY (D-018a, ADR-0036 S2). Cards only. Refunds (S4) and
 * webhooks (S3) are not implemented here: their capability flags stay off.
 */
export class StripePaymentAdapter implements PaymentProvider {
  readonly key = 'stripe';
  readonly developmentOnly = false;
  readonly testModeOnly = true;
  readonly capabilities = {
    initiate: true,
    authorize: false,
    capture: false,
    status: true,
    void: false,
    refundFull: false,
    refundPartial: false,
    verifyWebhook: false,
    reconcile: true,
    settlementInfo: false,
  } as const;

  private cached: { key: string; gateway: StripeGateway } | null = null;

  constructor(
    private readonly credentials: StripeCredentialSource,
    private readonly gatewayFor: (secretKey: string) => StripeGateway,
    private readonly settings: StripeAdapterSettings,
  ) {}

  /** Can this process register the adapter at all (production needs the explicit flag)? */
  static registrationAllowed(nodeEnv: string, productionEnabled: boolean): boolean {
    return stripeUsageRefusal({ configMode: 'SANDBOX', nodeEnv, productionEnabled }) === null;
  }

  async initiate(input: PaymentMutation): Promise<PaymentProviderOutcome> {
    if (input.idempotencyKey !== paymentIdempotencyKey(input.attemptId)) {
      throw new Error('INVALID_PAYMENT_IDEMPOTENCY_KEY');
    }
    if (!input.paymentId || !input.marketId || !input.orderId || !input.returnUrls) {
      throw new Error('INVALID_PAYMENT_REQUEST');
    }
    const amount = toStripeAmount(input.money.amountMinor, input.money.currency);
    if (amount === null) return { kind: 'UNSUPPORTED' };
    const gateway = await this.gateway();
    const now = (this.settings.now ?? (() => new Date()))();
    const session = await gateway.createCheckoutSession({
      idempotencyKey: input.idempotencyKey,
      amount,
      currency: input.money.currency.toLowerCase(),
      clientReferenceId: input.attemptId,
      successUrl: input.returnUrls.success,
      cancelUrl: input.returnUrls.cancel,
      expiresAt: clampSessionExpiry(now, input.expiresAt),
      metadata: {
        attempt_id: input.attemptId,
        payment_id: input.paymentId,
        order_id: input.orderId,
        market_id: input.marketId,
      },
    });
    this.assertTestMode(session);
    // The response must describe exactly what we asked for; otherwise the money binding is unclear.
    if (
      session.amountTotal !== amount ||
      session.currency?.toUpperCase() !== input.money.currency.toUpperCase() ||
      session.metadata['attempt_id'] !== input.attemptId
    ) {
      throw new Error('STRIPE_SESSION_MISMATCH');
    }
    return this.sessionOutcome(gateway, session);
  }

  async status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    const gateway = await this.gateway();
    if (input.providerSessionRef) {
      const session = await gateway.retrieveCheckoutSession(input.providerSessionRef);
      this.assertTestMode(session);
      return this.sessionOutcome(gateway, session);
    }
    if (input.providerPaymentId.startsWith('pi_')) {
      const intent = await gateway.retrievePaymentIntent(input.providerPaymentId);
      this.assertTestMode(intent);
      return this.intentOutcome(intent);
    }
    return { kind: 'UNKNOWN', code: 'STRIPE_NO_REFERENCE' };
  }

  async reconcile(input: PaymentStatusRequest): Promise<PaymentProviderOutcome> {
    return this.status(input);
  }

  /** Ends an unpaid session (key `expire:<attemptId>`); a paid session reports its payment. */
  async expire(
    input: PaymentMutation & { providerSessionRef: string },
  ): Promise<PaymentProviderOutcome> {
    const gateway = await this.gateway();
    try {
      const session = await gateway.expireCheckoutSession(
        input.providerSessionRef,
        input.idempotencyKey,
      );
      this.assertTestMode(session);
      return this.sessionOutcome(gateway, session);
    } catch (error) {
      // Stripe refuses to expire a session that is no longer open (completed or already expired):
      // read it back and report what it actually is, so a payment is applied, never dropped.
      if (error instanceof StripeGatewayError && error.kind === 'invalid_request') {
        const session = await gateway.retrieveCheckoutSession(input.providerSessionRef);
        this.assertTestMode(session);
        return this.sessionOutcome(gateway, session);
      }
      throw error;
    }
  }

  /** §12a 1: find what Stripe holds for an attempt by `metadata.attempt_id`. */
  async findByAttempt(input: {
    attemptId: string;
    createdAfter: Date;
  }): Promise<PaymentAttemptLookup> {
    const gateway = await this.gateway();
    const { sessions, exhaustive } = await gateway.findSessionsByAttempt(
      input.attemptId,
      input.createdAfter,
    );
    let intents: StripePaymentIntentView[] = [];
    let searchFailed = false;
    try {
      intents = await gateway.searchPaymentIntentsByAttempt(input.attemptId);
    } catch {
      // Search is eventually consistent and unavailable in some regions: not definitive evidence.
      searchFailed = true;
    }
    const outcomes: PaymentProviderOutcome[] = [];
    const covered = new Set<string>();
    for (const s of sessions) {
      this.assertTestMode(s);
      if (s.paymentIntentId) covered.add(s.paymentIntentId);
      outcomes.push(await this.sessionOutcome(gateway, s));
    }
    for (const p of intents) {
      this.assertTestMode(p);
      if (!covered.has(p.id)) outcomes.push(this.intentOutcome(p));
    }
    if (outcomes.length > 0) return { kind: 'FOUND', outcomes };
    return exhaustive && !searchFailed ? { kind: 'NONE' } : { kind: 'INCONCLUSIVE' };
  }

  // Not implemented in S2 (webhooks S3, refunds S4); the capability flags above are off.
  async authorize(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async capture(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async void(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async refund(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async verifyWebhook(_input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome> {
    return { kind: 'UNSUPPORTED' };
  }

  // ── internals ────────────────────────────────────────────────────────────────

  private async gateway(): Promise<StripeGateway> {
    const key = await this.credentials.secretKey();
    if (key === null) throw new Error('STRIPE_CREDENTIALS_MISSING');
    const refusal = stripeUsageRefusal({
      configMode: 'SANDBOX',
      nodeEnv: this.settings.nodeEnv,
      productionEnabled: this.settings.productionEnabled,
      secretKey: key,
    });
    if (refusal) throw new Error(refusal);
    if (this.cached?.key !== key) this.cached = { key, gateway: this.gatewayFor(key) };
    return this.cached.gateway;
  }

  private assertTestMode(object: { readonly livemode: boolean }): void {
    if (object.livemode !== false) throw new Error('STRIPE_LIVEMODE_MISMATCH');
  }

  private async sessionOutcome(
    gateway: StripeGateway,
    s: StripeSessionView,
  ): Promise<PaymentProviderOutcome> {
    if (s.status === 'expired') return { kind: 'EXPIRED' };
    if (s.status === 'open') {
      if (!s.url) return { kind: 'UNKNOWN', code: 'STRIPE_SESSION_WITHOUT_URL' };
      return {
        kind: 'REQUIRES_ACTION',
        providerSessionRef: s.id,
        ...(s.paymentIntentId ? { providerPaymentId: s.paymentIntentId } : {}),
        actionUrl: s.url,
        actionExpiresAt: new Date(s.expiresAt * 1000),
      };
    }
    if (s.status === 'complete' && s.paymentIntentId) {
      if (s.paymentStatus === 'unpaid') {
        return { kind: 'PROCESSING', providerPaymentId: s.paymentIntentId };
      }
      if (s.paymentStatus === 'paid') {
        const intent = await gateway.retrievePaymentIntent(s.paymentIntentId);
        this.assertTestMode(intent);
        return this.intentOutcome(intent);
      }
    }
    return { kind: 'UNKNOWN', code: 'STRIPE_SESSION_STATE_UNEXPECTED' };
  }

  private intentOutcome(p: StripePaymentIntentView): PaymentProviderOutcome {
    if (p.status === 'processing') return { kind: 'PROCESSING', providerPaymentId: p.id };
    if (p.status !== 'succeeded') return { kind: 'UNKNOWN', code: 'STRIPE_INTENT_NOT_SUCCEEDED' };
    const amountMinor = fromStripeAmount(p.amountReceived, p.currency);
    if (amountMinor === null || amountMinor <= 0n) {
      return { kind: 'UNKNOWN', code: 'STRIPE_AMOUNT_UNREADABLE', providerPaymentId: p.id };
    }
    const metadata: PaymentEvidenceMetadata = {
      ...(p.metadata['attempt_id'] ? { attemptId: p.metadata['attempt_id'] } : {}),
      ...(p.metadata['payment_id'] ? { paymentId: p.metadata['payment_id'] } : {}),
      ...(p.metadata['order_id'] ? { orderId: p.metadata['order_id'] } : {}),
      ...(p.metadata['market_id'] ? { marketId: p.metadata['market_id'] } : {}),
    };
    const fee = p.fee ? fromStripeAmount(p.fee.amount, p.fee.currency) : null;
    return {
      kind: 'SUCCEEDED',
      providerPaymentId: p.id,
      capture: {
        amountMinor,
        currency: p.currency.toUpperCase(),
        livemode: p.livemode,
        // Connect (a connected account id) is not used in test mode S2.
        account: null,
        metadata,
        ...(p.fee && fee !== null
          ? { fee: { amountMinor: fee, currency: p.fee.currency.toUpperCase() } }
          : {}),
      },
    };
  }
}
