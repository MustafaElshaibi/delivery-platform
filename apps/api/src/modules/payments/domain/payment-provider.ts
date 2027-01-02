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
  /** A status read reports the processing fee of a captured payment (now or later). */
  readonly reportsFee: boolean;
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
  /**
   * When the attempt was committed. A replay of a create must send exactly the parameters of the
   * first call, so anything time-based is derived from this and never from the clock.
   */
  readonly attemptCreatedAt?: Date;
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

/** One refund call (ADR-0036 §6.1): always the attempt's own provider config and the refund's own key. */
export interface PaymentRefundRequest {
  readonly refundId: string;
  /** `refund:<refundId>`: the same key for the life of the refund. */
  readonly idempotencyKey: string;
  readonly attemptId: string;
  readonly paymentId: string;
  readonly orderId: string;
  readonly marketId: string;
  readonly providerConfigId: string;
  /** The provider's reference of the payment being refunded (Stripe: `pi_…`). */
  readonly providerPaymentRef: string;
  readonly money: PaymentMoney;
}

export interface PaymentRefundStatusRequest {
  readonly refundId: string;
  readonly providerPaymentRef: string;
  /** Absent when the create response was lost: the adapter then lists by our metadata. */
  readonly providerRefundRef?: string;
}

/**
 * What the provider says about a refund. `SUCCEEDED` and `FAILED` are definitive evidence;
 * `PENDING` waits for a webhook; `UNKNOWN` (timeout, 5xx, unreadable) is never a failure;
 * `NOT_FOUND` only comes from a status read.
 */
export type PaymentRefundOutcome =
  | {
      readonly kind: 'SUCCEEDED';
      readonly providerRefundRef: string;
      readonly amountMinor: bigint;
      readonly currency: string;
      readonly livemode: boolean;
    }
  | {
      readonly kind: 'PENDING';
      readonly providerRefundRef: string;
      readonly amountMinor: bigint;
      readonly currency: string;
      readonly livemode: boolean;
    }
  | { readonly kind: 'FAILED'; readonly code: string; readonly providerRefundRef?: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string }
  | { readonly kind: 'NOT_FOUND' }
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

/**
 * What a connection test found. `UNAVAILABLE` says nothing about the saved credentials: the
 * provider did not answer, or answered with something other than a refusal of the key.
 */
export type PaymentConnectionCheck =
  'OK' | 'CREDENTIALS_MISSING' | 'CREDENTIALS_REFUSED' | 'UNAVAILABLE';

export interface PaymentProvider {
  readonly key: string;
  readonly developmentOnly: boolean;
  /** True for an adapter that must never be configured or used in PRODUCTION mode (Stripe, S2). */
  readonly testModeOnly?: boolean;
  readonly capabilities: PaymentProviderCapabilities;
  /** Asks the provider whether it accepts the saved credentials. Reads only; never moves money. */
  checkConnection(): Promise<PaymentConnectionCheck>;
  initiate(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  authorize(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  capture(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome>;
  void(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  /** Ends an unpaid hosted session (key `expire:<attemptId>`); a paid session reports SUCCEEDED. */
  expire(
    input: PaymentMutation & { readonly providerSessionRef: string },
  ): Promise<PaymentProviderOutcome>;
  /** Idempotent on `input.idempotencyKey`: the same key never creates a second provider refund. */
  refund(input: PaymentRefundRequest): Promise<PaymentRefundOutcome>;
  refundStatus(input: PaymentRefundStatusRequest): Promise<PaymentRefundOutcome>;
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
