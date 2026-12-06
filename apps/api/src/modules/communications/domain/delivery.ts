import type { EmailTemplate } from './email-templates.js';

/**
 * Outcome of handing one message to one provider (D-019: a timeout is not a failure).
 * - ACCEPTED: the provider took the message.
 * - REJECTED: permanently refused (bad number, bad credentials).
 * - RETRYABLE: definitely not sent, but could work later (throttled, unreachable).
 * - UNKNOWN: no answer; the message may still arrive.
 */
export type DeliveryOutcome = 'ACCEPTED' | 'REJECTED' | 'RETRYABLE' | 'UNKNOWN';

export type MessageChannel = 'SMS' | 'EMAIL';

export interface OutboundCode {
  /** Soft reference to what asked for the message (the verification challenge). */
  referenceId: string;
  channel: MessageChannel;
  /** E.164 phone or lower-case email. */
  target: string;
  purpose: string;
  code: string;
}

/** An email that is not a verification code (T-NOTIFY-004). */
export interface OutboundEmail {
  referenceId: string;
  channel: 'EMAIL';
  target: string;
  purpose: string;
  template: EmailTemplate;
}

export type OutboundMessage = OutboundCode | OutboundEmail;

export interface ProviderResult {
  outcome: DeliveryOutcome;
  /** Short machine class such as a provider error number. Never message text or the code. */
  errorClass?: string;
}

export interface ProviderAdapter {
  readonly key: string;
  /** Development adapters are never used in production, whatever the routes say. */
  readonly developmentOnly: boolean;
  readonly channels: readonly MessageChannel[];
  /** Secrets an account of this adapter needs; stored encrypted. */
  readonly credentialFields?: readonly string[];
  send(message: OutboundMessage, credentials?: Record<string, string>): Promise<ProviderResult>;
}

export interface RouteEntry {
  providerCode: string;
  adapter: string;
  /** ISO 3166-1 alpha-2, or null for the default chain. */
  country: string | null;
  priority: number;
  encryptedCredentials?: string | null;
}

/** A country's own routes replace the default chain; lower priority is tried first. */
export function selectChain(
  routes: readonly RouteEntry[],
  country: string | undefined,
): RouteEntry[] {
  const own = country ? routes.filter((r) => r.country === country) : [];
  const chain = own.length ? own : routes.filter((r) => r.country === null);
  return [...chain].sort(
    (a, b) => a.priority - b.priority || a.providerCode.localeCompare(b.providerCode),
  );
}
