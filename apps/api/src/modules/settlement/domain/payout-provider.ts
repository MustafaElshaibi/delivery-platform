/**
 * The payout provider port (settlement-lifecycle §5.2, D-041; the ADR-0031 pattern). Framework-free:
 * no provider SDK and no internal payout state leaks through it. No real adapter exists: one is
 * written only after a provider's official payout API is verified (D-018a, D-041).
 *
 * Rules every adapter keeps:
 * - `initiate` is idempotent on `idempotencyKey` (`payout:<id>`): the same key never pays twice.
 * - `UNKNOWN` means the provider MAY have acted. Never retry it under another key; read `status`.
 * - `DECLINED` is only for a refusal before the provider accepted anything.
 * - `status` is read before every `initiate`, and `NOT_FOUND` is followed by a send: it must be
 *   definitive. A search that may be incomplete answers `UNKNOWN`.
 */
export interface PayoutProviderCapabilities {
  readonly initiate: boolean;
  readonly status: boolean;
  readonly verifyWebhook: boolean;
  /** The provider reports its own fee in the outcome (N14 is then posted from provider data). */
  readonly reportsFee: boolean;
  /** The provider reports a bank return after success (it opens a case, never moves money). */
  readonly reportsReturn: boolean;
}

export interface PayoutMoney {
  readonly amountMinor: bigint;
  readonly currency: string;
}

/** What the provider needs to pay: decrypted for this call only, never logged or stored. */
export interface PayoutDestinationDetails {
  readonly destinationId: string;
  readonly version: number;
  readonly details: Readonly<Record<string, string>>;
}

export interface PayoutInitiateRequest {
  readonly payoutId: string;
  /** `payout:<payoutId>`: the same key for the life of the payout, also after UNKNOWN. */
  readonly idempotencyKey: string;
  readonly marketId: string;
  readonly money: PayoutMoney;
  readonly destination: PayoutDestinationDetails;
}

export interface PayoutStatusRequest {
  readonly payoutId: string;
  readonly idempotencyKey: string;
  /** Absent when the initiate response was lost: the provider is then asked by key. */
  readonly providerRef?: string;
}

/**
 * What the provider says about a payout.
 * - `ACCEPTED`: it holds the payout and has not finished (money may be moving).
 * - `SUCCEEDED` / `FAILED`: definitive evidence, with the money the provider reports.
 * - `DECLINED`: refused before acceptance (from `initiate` only).
 * - `RETURNED`: the provider reports the bank returned a succeeded payout (a report, not a fact).
 * - `UNKNOWN`: timeout, 5xx or unreadable. The provider may have acted.
 * - `NOT_FOUND`: from a status read only: the provider holds nothing under the key.
 */
export type PayoutProviderOutcome =
  | { readonly kind: 'ACCEPTED'; readonly providerRef: string }
  | {
      readonly kind: 'SUCCEEDED';
      readonly providerRef: string;
      readonly amountMinor: bigint;
      readonly currency: string;
      /** The fee the provider charged, when it says so. */
      readonly feeMinor?: bigint;
    }
  | { readonly kind: 'FAILED'; readonly code: string; readonly providerRef?: string }
  | { readonly kind: 'DECLINED'; readonly code: string }
  | { readonly kind: 'RETURNED'; readonly providerRef?: string }
  | { readonly kind: 'UNKNOWN'; readonly code: string; readonly providerRef?: string }
  | { readonly kind: 'NOT_FOUND' }
  | { readonly kind: 'UNSUPPORTED' };

export interface PayoutWebhookRequest {
  readonly rawBody: Uint8Array;
  readonly signatureHeader: string;
  /** Accepted signing secrets, current first (a rotation keeps the old one for a while). */
  readonly secrets: readonly string[];
  readonly toleranceSeconds: number;
  readonly nowSeconds?: number;
}

/** A verified event, reduced to an allow-list. Anything else in the body is dropped. */
export interface PayoutWebhookEvent {
  readonly eventId: string;
  readonly eventType: string;
  readonly livemode: boolean;
  readonly createdAt: Date | null;
  /** Our key (`payout:<id>`), when the event carries it. */
  readonly payoutKey?: string;
  readonly providerRef?: string;
  /** What the event says about the payout; absent for an event this platform does not act on. */
  readonly outcome?: PayoutProviderOutcome;
}

export type PayoutWebhookResult =
  | { readonly kind: 'VERIFIED'; readonly event: PayoutWebhookEvent }
  | { readonly kind: 'INVALID' }
  | { readonly kind: 'OUTSIDE_TOLERANCE' }
  | { readonly kind: 'UNSUPPORTED' };

export interface PayoutProvider {
  readonly key: string;
  readonly capabilities: PayoutProviderCapabilities;
  /** The request header that carries the webhook signature. */
  readonly signatureHeader: string;
  /** The webhook secret from the environment, used until a provider account stores one. */
  readonly environmentWebhookSecret: string;
  initiate(input: PayoutInitiateRequest): Promise<PayoutProviderOutcome>;
  status(input: PayoutStatusRequest): Promise<PayoutProviderOutcome>;
  verifyWebhook(input: PayoutWebhookRequest): PayoutWebhookResult;
}

/**
 * A provider may send payouts only if it can also be asked by our key whether it holds one:
 * nothing that might be a repeat is sent without asking first (ADR-0043).
 */
export function canSendPayouts(provider: PayoutProvider): boolean {
  return provider.capabilities.initiate && provider.capabilities.status;
}

/** The provider key as stored on a payout (a short code, never a URL or a secret). */
export const PAYOUT_PROVIDER_KEY = /^[a-z0-9][a-z0-9-]{1,31}$/;

/** A provider reference or code as short printable text: anything else could carry personal data. */
export function sanitizeProviderText(value: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(value) ? value : 'UNREADABLE';
}
