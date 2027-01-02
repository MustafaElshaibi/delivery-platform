import {
  fromStripeAmount,
  clampSessionExpiry,
  stripeUsageRefusal,
  toStripeAmount,
} from '../../domain/stripe-rules.js';
import {
  paymentIdempotencyKey,
  providerOperationKey,
  type PaymentAttemptLookup,
  type PaymentConnectionCheck,
  type PaymentEvidenceMetadata,
  type PaymentMutation,
  type PaymentProvider,
  type PaymentProviderOutcome,
  type PaymentRefundOutcome,
  type PaymentRefundRequest,
  type PaymentRefundStatusRequest,
  type PaymentStatusRequest,
  type PaymentWebhookOutcome,
  type PaymentWebhookRequest,
} from '../../domain/payment-provider.js';
import {
  isDefinitiveRefusal,
  StripeGatewayError,
  type StripeGateway,
  type StripePaymentIntentView,
  type StripeRefundView,
  type StripeSessionView,
} from './stripe-gateway.js';
import { parseStripeEvent } from './stripe-events.js';
import { verifyStripeSignature } from './stripe-webhook.adapter.js';

/** Where the adapter gets the (decrypted, never logged) SANDBOX secret key. */
export interface StripeCredentialSource {
  secretKey(): Promise<string | null>;
  webhookSigningSecret(): Promise<string | null>;
}

/** Inside the shared WEBHOOK_TOLERANCE_* range; the inbox uses the `payments.webhooks` policy. */
const PORT_TOLERANCE_SECONDS = 300;

export interface StripeAdapterSettings {
  readonly nodeEnv: string;
  readonly productionEnabled: boolean;
  readonly now?: () => Date;
}

/**
 * Stripe hosted Checkout, TEST MODE ONLY (D-018a, ADR-0036 S2). Cards only. Refunds (S4) are
 * implemented here, test mode only. Webhooks arrive through the S3 inbox
 * (`StripeWebhookAdapter`); `verifyWebhook` is the same check and parser behind the provider port.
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
    refundFull: true,
    refundPartial: true,
    verifyWebhook: true,
    reconcile: true,
    settlementInfo: false,
    reportsFee: true,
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

  /** The secret key only: the signing secret is proven by the first event Stripe sends. */
  async checkConnection(): Promise<PaymentConnectionCheck> {
    if ((await this.credentials.secretKey()) === null) return 'CREDENTIALS_MISSING';
    const gateway = await this.gateway();
    try {
      this.assertTestMode(await gateway.retrieveBalance());
      return 'OK';
    } catch (error) {
      if (!(error instanceof StripeGatewayError)) throw error;
      return error.kind === 'authentication' ? 'CREDENTIALS_REFUSED' : 'UNAVAILABLE';
    }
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
    const params = {
      idempotencyKey: input.idempotencyKey,
      amount,
      currency: input.money.currency.toLowerCase(),
      clientReferenceId: input.attemptId,
      successUrl: input.returnUrls.success,
      cancelUrl: input.returnUrls.cancel,
      expiresAt: clampSessionExpiry(input.attemptCreatedAt ?? now, input.expiresAt),
      metadata: {
        attempt_id: input.attemptId,
        payment_id: input.paymentId,
        order_id: input.orderId,
        market_id: input.marketId,
      },
    };
    let session: StripeSessionView;
    try {
      session = await gateway.createCheckoutSession(params);
    } catch (error) {
      // A 4xx refusal is definitive (ADR-0036 A4): Stripe created nothing for this key. A replay
      // of a create that succeeded gets the stored success before any validation, and different
      // parameters are an `idempotency` error, so neither ends here.
      if (isDefinitiveRefusal(error)) {
        return { kind: 'DECLINED', code: (error.code ?? 'STRIPE_REFUSED').slice(0, 64) };
      }
      throw error;
    }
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

  // Not implemented: the capability flags above are off.
  async authorize(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async capture(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  async void(_input: PaymentMutation): Promise<PaymentProviderOutcome> {
    return { kind: 'UNSUPPORTED' };
  }
  /**
   * T-PAYMENT-004: one Stripe refund of a PaymentIntent, test mode only, with OUR idempotency key
   * (`refund:<refundId>`) and our ids in the metadata. Only a 4xx Stripe refusal is definitive;
   * a timeout, 409, 429, 5xx or any unreadable answer is UNKNOWN and never retried with a new key.
   */
  async refund(input: PaymentRefundRequest): Promise<PaymentRefundOutcome> {
    if (input.idempotencyKey !== providerOperationKey('refund', input.refundId)) {
      throw new Error('INVALID_REFUND_IDEMPOTENCY_KEY');
    }
    if (!input.providerPaymentRef.startsWith('pi_')) {
      return { kind: 'FAILED', code: 'STRIPE_NO_PAYMENT_REFERENCE' };
    }
    const amount = toStripeAmount(input.money.amountMinor, input.money.currency);
    if (amount === null || amount <= 0) return { kind: 'UNSUPPORTED' };
    const gateway = await this.gateway();
    let view: StripeRefundView;
    try {
      view = await gateway.createRefund({
        idempotencyKey: input.idempotencyKey,
        paymentIntentId: input.providerPaymentRef,
        amount,
        metadata: {
          refund_id: input.refundId,
          attempt_id: input.attemptId,
          payment_id: input.paymentId,
          order_id: input.orderId,
          market_id: input.marketId,
        },
      });
    } catch (error) {
      if (isDefinitiveRefusal(error)) {
        return { kind: 'FAILED', code: (error.code ?? 'STRIPE_REFUSED').slice(0, 64) };
      }
      return {
        kind: 'UNKNOWN',
        code: error instanceof StripeGatewayError ? error.kind : 'unknown',
      };
    }
    return this.refundOutcome(view, input);
  }

  /** A status read: by Stripe's reference, else by listing the payment's refunds for our id. */
  async refundStatus(input: PaymentRefundStatusRequest): Promise<PaymentRefundOutcome> {
    const gateway = await this.gateway();
    try {
      let view: StripeRefundView | undefined;
      if (input.providerRefundRef) {
        view = await gateway.retrieveRefund(input.providerRefundRef);
      } else {
        const { refunds, exhaustive } = await gateway.listRefunds(input.providerPaymentRef);
        view = refunds.find((r) => r.metadata['refund_id'] === input.refundId);
        if (!view)
          return exhaustive ? { kind: 'NOT_FOUND' } : { kind: 'UNKNOWN', code: 'INCOMPLETE_LIST' };
      }
      return this.refundOutcome(view, {
        refundId: input.refundId,
        providerPaymentRef: input.providerPaymentRef,
      });
    } catch (error) {
      if (error instanceof StripeGatewayError && error.code === 'resource_missing') {
        return { kind: 'NOT_FOUND' };
      }
      return {
        kind: 'UNKNOWN',
        code: error instanceof StripeGatewayError ? error.kind : 'unknown',
      };
    }
  }

  /**
   * The provider-port form of the check. The evidence path is the inbox's `StripeWebhookAdapter`
   * (it stores the event and applies it); nothing calls this in the platform today.
   */
  async verifyWebhook(input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome> {
    const refusal = stripeUsageRefusal({
      configMode: 'SANDBOX',
      nodeEnv: this.settings.nodeEnv,
      productionEnabled: this.settings.productionEnabled,
    });
    const secret = refusal ? null : await this.credentials.webhookSigningSecret();
    if (secret === null) return { kind: 'UNSUPPORTED' };
    const rawBody = Buffer.from(input.payload);
    const now = (this.settings.now ?? (() => new Date()))();
    const check = verifyStripeSignature({
      rawBody,
      signatureHeader: input.signature,
      secret,
      toleranceSeconds: PORT_TOLERANCE_SECONDS,
      nowSeconds: Math.floor(now.getTime() / 1000),
    });
    const event = check === 'VALID' ? parseStripeEvent(rawBody) : null;
    if (!event || event.livemode !== false) return { kind: 'INVALID' };
    const p = event.projection;
    const reference = p['paymentRef'] ?? p['objectId'];
    if (typeof reference !== 'string' || !reference) return { kind: 'INVALID' };
    return { kind: 'VERIFIED', eventId: event.eventId, providerPaymentId: reference };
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

  /** The answer must describe exactly our refund; anything else is unreadable evidence. */
  private refundOutcome(
    r: StripeRefundView,
    ours: {
      refundId: string;
      providerPaymentRef: string;
      money?: { amountMinor: bigint; currency: string };
    },
  ): PaymentRefundOutcome {
    if (r.livemode !== false) throw new Error('STRIPE_LIVEMODE_MISMATCH');
    if (
      r.metadata['refund_id'] !== ours.refundId ||
      r.paymentIntentId !== ours.providerPaymentRef
    ) {
      return { kind: 'UNKNOWN', code: 'STRIPE_REFUND_MISMATCH' };
    }
    const amountMinor = fromStripeAmount(r.amount, r.currency);
    if (
      amountMinor === null ||
      (ours.money &&
        (amountMinor !== ours.money.amountMinor ||
          r.currency.toUpperCase() !== ours.money.currency.toUpperCase()))
    ) {
      return { kind: 'UNKNOWN', code: 'STRIPE_REFUND_MISMATCH' };
    }
    const base = {
      providerRefundRef: r.id,
      amountMinor,
      currency: r.currency.toUpperCase(),
      livemode: false,
    };
    if (r.status === 'succeeded') return { kind: 'SUCCEEDED', ...base };
    if (r.status === 'pending' || r.status === 'requires_action')
      return { kind: 'PENDING', ...base };
    if (r.status === 'failed' || r.status === 'canceled') {
      return {
        kind: 'FAILED',
        code: (r.failureReason ?? r.status).slice(0, 64),
        providerRefundRef: r.id,
      };
    }
    return { kind: 'UNKNOWN', code: 'STRIPE_REFUND_STATE_UNEXPECTED' };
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
