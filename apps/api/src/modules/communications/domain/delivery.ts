import type { EmailTemplate } from './email-templates.js';

/**
 * Outcome of handing one message to one provider (D-019: a timeout is not a failure).
 * - ACCEPTED: the provider took the message.
 * - REJECTED: permanently refused (bad number, bad credentials).
 * - RETRYABLE: definitely not sent, but could work later (throttled, unreachable).
 * - UNKNOWN: no answer; the message may still arrive.
 */
export type DeliveryOutcome = 'ACCEPTED' | 'REJECTED' | 'RETRYABLE' | 'UNKNOWN';

/**
 * How a message travels. `WHATSAPP` is a channel of its own, but it delivers the same phone code
 * as SMS, so both share the phone chains (ADR-0026).
 */
export type MessageChannel = 'SMS' | 'EMAIL' | 'WHATSAPP';

/** What a chain is configured for: phone codes (`SMS`) or email. */
export type ChainChannel = 'SMS' | 'EMAIL';

/** Whether a provider with these channels can take part in a chain. */
export function carries(channels: readonly MessageChannel[], chain: ChainChannel): boolean {
  return channels.includes(chain) || (chain === 'SMS' && channels.includes('WHATSAPP'));
}

export interface OutboundCode {
  /** Soft reference to what asked for the message (the verification challenge). */
  referenceId: string;
  channel: ChainChannel;
  /** E.164 phone or lower-case email. */
  target: string;
  purpose: string;
  code: string;
  /**
   * The recipient's market when the caller knows it (ADR-0026). Only chooses the chain and the
   * template: the router drops one that is not an active market of the phone's country.
   */
  marketId?: string | undefined;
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
  /** As in {@link OutboundCode}; email has no country, so it only chooses templates. */
  marketId?: string | undefined;
}

/** A short SMS that is not a code: a notice about an account's own security (D-061b). */
export interface OutboundText {
  referenceId: string;
  channel: 'SMS';
  target: string;
  purpose: string;
  text: string;
  /** As in {@link OutboundCode}: chooses the market's chain. */
  marketId?: string | undefined;
}

export type OutboundMessage = OutboundCode | OutboundEmail | OutboundText;

export interface ProviderResult {
  outcome: DeliveryOutcome;
  /** Short machine class such as a provider error number. Never message text or the code. */
  errorClass?: string;
  /** The provider's identifier of the message. Only its hash is stored (see `messageRef`). */
  providerMessageId?: string | undefined;
  /** What the provider says this attempt cost. Absent means unknown, never zero. */
  price?: Price | undefined;
}

/** An exact decimal string as the provider reported it, and its currency when it names one. */
export interface Price {
  amount: string;
  currency: string | null;
}

/** What a delivery receipt says, in our own words. `DELIVERED` and `FAILED` are final. */
export type DeliveryState = 'UNKNOWN' | 'ACCEPTED' | 'DELIVERED' | 'FAILED';

export interface Receipt {
  providerMessageId: string;
  state: DeliveryState;
  price?: Price | undefined;
}

export interface ReceiptRequest {
  /** The public URL the provider was given, never taken from the request's Host header. */
  url: string;
  header: (name: string) => string | undefined;
  rawBody: Buffer;
  now: Date;
}

/** How one adapter authenticates and reads the provider's status callbacks. */
export interface ReceiptSupport {
  /**
   * Null: the signature is missing or wrong, or the account cannot verify one. An empty list:
   * authentic, with nothing for us in it. Nothing may be read from the body before the check,
   * beyond what the provider's own signature scheme requires.
   */
  read(request: ReceiptRequest, credentials: Record<string, string>): Receipt[] | null;
  /** A provider's GET check of the endpoint: the text to echo, or null to refuse. */
  handshake?(query: Record<string, unknown>, credentials: Record<string, string>): string | null;
}

export interface SendOptions {
  /** Where the provider should report delivery, when receipts are configured. */
  receiptUrl?: string | undefined;
}

export interface ProviderAdapter {
  readonly key: string;
  /** Development adapters are never used in production, whatever the routes say. */
  readonly developmentOnly: boolean;
  readonly channels: readonly MessageChannel[];
  /** Secrets an account of this adapter needs; stored encrypted. */
  readonly credentialFields?: readonly string[];
  /** Secrets an account may also have (for receipts); stored with the others. */
  readonly optionalCredentialFields?: readonly string[];
  /** Why these credentials may not be saved, or null. Absent: any complete set may be. */
  refuseCredentials?(credentials: Record<string, string>): { code: string; message: string } | null;
  /** Absent: this provider has no delivery receipts here. */
  readonly receipts?: ReceiptSupport;
  send(
    message: OutboundMessage,
    credentials?: Record<string, string>,
    options?: SendOptions,
  ): Promise<ProviderResult>;
}

export interface RouteEntry {
  providerId?: string;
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
