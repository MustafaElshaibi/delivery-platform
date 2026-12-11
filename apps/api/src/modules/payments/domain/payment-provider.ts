/** Provider contract for D-018a. No provider SDK or internal payment state leaks into this port. */
export interface PaymentProviderCapabilities {
  readonly initiate: boolean;
  readonly authorize: boolean;
  readonly capture: boolean;
  readonly status: boolean;
  readonly void: boolean;
  readonly refundFull: boolean;
  readonly refundPartial: boolean;
  readonly verifyWebhook: boolean;
  readonly reconcile: boolean;
  readonly settlementInfo: boolean;
}

export interface PaymentMoney {
  readonly amountMinor: bigint;
  readonly currency: string;
}

/**
 * Every mutating request has an immutable internal attempt ID and its derived key. Persist the
 * attempt before dispatch in a later task; retry that attempt with the SAME key. A new attempt
 * needs a new ID. Never retry UNKNOWN through another provider before status/reconciliation.
 */
export interface PaymentMutation {
  readonly attemptId: string;
  readonly idempotencyKey: string;
  readonly paymentId: string;
  readonly marketId: string;
  readonly money: PaymentMoney;
  /** Hosted collection (ADR-0036): the order, for metadata and evidence. */
  readonly orderId?: string;
  /** Where the hosted page sends the customer back to (allow-listed base URL, no secrets). */
  readonly returnUrls?: { readonly success: string; readonly cancel: string };
  /** The hosted session must not outlive the order's payment deadline. */
  readonly expiresAt?: Date;
}

/** Operation key for expire, void, capture and refund calls (ADR-0036 §9.3). */
export function providerOperationKey(
  op: 'expire' | 'void' | 'capture' | 'refund',
  id: string,
): string {
  if (!id) throw new Error('PAYMENT_OPERATION_ID_REQUIRED');
  return `${op}:${id}`;
}

/** The ids a provider echoes back (our metadata) so a capture can be matched to its attempt. */
export interface PaymentEvidenceMetadata {
  readonly attemptId?: string;
  readonly paymentId?: string;
  readonly orderId?: string;
  readonly marketId?: string;
}

export function paymentIdempotencyKey(attemptId: string): string {
  if (!attemptId) throw new Error('PAYMENT_ATTEMPT_ID_REQUIRED');
  return `payment-attempt:${attemptId}`;
}

export type PaymentProviderOutcome =
  | {
      readonly kind: 'SUCCEEDED';
      readonly providerPaymentId: string;
      /** What the provider reports it collected (hosted collection); absent for legacy results. */
      readonly capture?: {
        readonly amountMinor: bigint;
        readonly currency: string;
        readonly livemode: boolean;
        readonly account: string | null;
        readonly metadata: PaymentEvidenceMetadata;
        readonly fee?: { readonly amountMinor: bigint; readonly currency: string };
      };
    }
  | {
      readonly kind: 'REQUIRES_ACTION';
      /** Absent while the provider has no payment object yet (Stripe: until the customer pays). */
      readonly providerPaymentId?: string;
      readonly actionUrl: string;
      readonly providerSessionRef?: string;
      readonly actionExpiresAt?: Date;
    }
  /** The provider is processing the payment (no money confirmed yet). */
  | { readonly kind: 'PROCESSING'; readonly providerPaymentId: string }
  /** The provider confirms the hosted session ended with no payment. */
  | { readonly kind: 'EXPIRED' }
  | { readonly kind: 'DECLINED'; readonly code: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string; readonly providerPaymentId?: string }
  | { readonly kind: 'UNSUPPORTED' };

export interface PaymentStatusRequest {
  readonly providerPaymentId: string;
  readonly providerSessionRef?: string;
}

export interface PaymentWebhookRequest {
  readonly payload: Uint8Array;
  readonly signature: string;
}

export type PaymentWebhookOutcome =
  | { readonly kind: 'VERIFIED'; readonly eventId: string; readonly providerPaymentId: string }
  | { readonly kind: 'INVALID' }
  | { readonly kind: 'UNSUPPORTED' };

/** What the provider holds for one of our attempts, found by our own metadata (§12a 1). */
export type PaymentAttemptLookup =
  /** One entry per provider session/payment bound to the attempt (normally exactly one). */
  | { readonly kind: 'FOUND'; readonly outcomes: readonly PaymentProviderOutcome[] }
  /** The provider confirms it holds nothing for the attempt: a new attempt may start. */
  | { readonly kind: 'NONE' }
  /** The search could not give a definitive answer (eventual consistency, truncation). */
  | { readonly kind: 'INCONCLUSIVE' };

export interface PaymentProvider {
  readonly key: string;
  readonly developmentOnly: boolean;
  /** True for an adapter that must never be configured or used in PRODUCTION mode (Stripe, S2). */
  readonly testModeOnly?: boolean;
  readonly capabilities: PaymentProviderCapabilities;
  initiate(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  authorize(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  capture(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome>;
  void(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  /** Ends an unpaid hosted session (key `expire:<attemptId>`); a paid session reports SUCCEEDED. */
  expire(
    input: PaymentMutation & { readonly providerSessionRef: string },
  ): Promise<PaymentProviderOutcome>;
  refund(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  verifyWebhook(input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome>;
  reconcile(input: PaymentStatusRequest): Promise<PaymentProviderOutcome>;
  /**
   * Looks the attempt up by our metadata (`attempt_id`) when no provider reference was stored,
   * e.g. after a create whose response was lost and whose idempotency window has passed.
   */
  findByAttempt?(input: {
    readonly attemptId: string;
    readonly createdAfter: Date;
  }): Promise<PaymentAttemptLookup>;
}
