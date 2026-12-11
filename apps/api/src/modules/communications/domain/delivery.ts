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
  /**
   * The text to send when a published template covers this message (T-NOTIFY-002). Absent: the
   * adapter sends its built-in text.
   */
  text?: string | undefined;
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
  /** ISO 3166-1 alpha-2. All three scope fields null or absent: the default chain. */
  country: string | null;
  marketId?: string | null;
  operatorId?: string | null;
  priority: number;
  encryptedCredentials?: string | null;
}

/** What is known about where a message goes. */
export interface Destination {
  operatorId?: string | undefined;
  marketId?: string | undefined;
  country?: string | undefined;
}

/**
 * The most specific chain that exists replaces the others: mobile operator, then market, then
 * country, then default. Lower priority is tried first.
 */
export function selectChain(routes: readonly RouteEntry[], to: Destination): RouteEntry[] {
  const levels = [
    routes.filter((r) => to.operatorId !== undefined && r.operatorId === to.operatorId),
    routes.filter((r) => to.marketId !== undefined && r.marketId === to.marketId),
    routes.filter((r) => to.country !== undefined && r.country === to.country),
    routes.filter((r) => !r.country && !r.marketId && !r.operatorId),
  ];
  const chain = levels.find((level) => level.length > 0) ?? [];
  return [...chain].sort(
    (a, b) => a.priority - b.priority || a.providerCode.localeCompare(b.providerCode),
  );
}

export interface OperatorEntry {
  id: string;
  country: string;
  prefixes: readonly string[];
}

/**
 * The operator whose prefix starts the national number; the longest prefix wins. A ported number
 * keeps its old prefix, so this is a preference, not a fact (D-019: "operator where reliable").
 */
export function matchOperator(
  operators: readonly OperatorEntry[],
  country: string,
  nationalNumber: string,
): string | undefined {
  let best: { id: string; length: number } | undefined;
  for (const operator of operators) {
    if (operator.country !== country) continue;
    for (const prefix of operator.prefixes) {
      if (nationalNumber.startsWith(prefix) && prefix.length > (best?.length ?? 0)) {
        best = { id: operator.id, length: prefix.length };
      }
    }
  }
  return best?.id;
}

export type ProviderHealth = 'NO_DATA' | 'HEALTHY' | 'DEGRADED' | 'FAILING';

/** Shown to administrators only; routing does not react to it. */
export function providerHealth(attempts: number, accepted: number): ProviderHealth {
  if (attempts === 0) return 'NO_DATA';
  if (accepted === 0) return 'FAILING';
  return accepted / attempts >= 0.9 ? 'HEALTHY' : 'DEGRADED';
}
