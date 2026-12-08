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
}

export function paymentIdempotencyKey(attemptId: string): string {
  if (!attemptId) throw new Error('PAYMENT_ATTEMPT_ID_REQUIRED');
  return `payment-attempt:${attemptId}`;
}

export type PaymentProviderOutcome =
  | { readonly kind: 'SUCCEEDED'; readonly providerPaymentId: string }
  | {
      readonly kind: 'REQUIRES_ACTION';
      readonly providerPaymentId: string;
      readonly actionUrl: string;
    }
  | { readonly kind: 'DECLINED'; readonly code: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string; readonly providerPaymentId?: string }
  | { readonly kind: 'UNSUPPORTED' };

export interface PaymentStatusRequest {
  readonly providerPaymentId: string;
}

export interface PaymentWebhookRequest {
  readonly payload: Uint8Array;
  readonly signature: string;
}

export type PaymentWebhookOutcome =
  | { readonly kind: 'VERIFIED'; readonly eventId: string; readonly providerPaymentId: string }
  | { readonly kind: 'INVALID' }
  | { readonly kind: 'UNSUPPORTED' };

export interface PaymentProvider {
  readonly key: string;
  readonly developmentOnly: boolean;
  readonly capabilities: PaymentProviderCapabilities;
  initiate(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  authorize(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  capture(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  status(input: PaymentStatusRequest): Promise<PaymentProviderOutcome>;
  void(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  refund(input: PaymentMutation): Promise<PaymentProviderOutcome>;
  verifyWebhook(input: PaymentWebhookRequest): Promise<PaymentWebhookOutcome>;
  reconcile(input: PaymentStatusRequest): Promise<PaymentProviderOutcome>;
}
