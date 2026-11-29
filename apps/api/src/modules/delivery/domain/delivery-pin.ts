/**
 * Delivery confirmation PIN rules (T-DELIVERY-009, D-025, ADR-0018). Pure: no NestJS, Prisma or
 * crypto here. The PIN confirms the handover only; cash collection is checked separately.
 */

/** Six digits (D-025 as updated in session 28; supersedes the four digits of TR-C05). */
export const PIN_DIGITS = 6;
export const PIN_PATTERN = /^[0-9]{6}$/;

/**
 * D-009 incident causes on the customer's side. Only failed deliveries resolved with one of these
 * count as the customer's prior failed deliveries for the PIN risk rule.
 */
export const CUSTOMER_CAUSED_FAILURES = [
  'CUSTOMER_UNREACHABLE',
  'INCORRECT_ADDRESS',
  'CUSTOMER_REFUSED',
] as const;

/** Per-market risk rules for cash deliveries (policy `delivery.pin_risk`); all off by default. */
export interface PinRiskRules {
  allCashOrders: boolean;
  newCustomers: boolean;
  /** 0 = off. */
  failedDeliveriesAtLeast: number;
}

/** The customer's history, read only when a rule needs it. */
export interface CustomerRisk {
  /** D-021's "established customer" (policy `customer.cash_orders`). */
  established: boolean;
  /** Customer-caused failed deliveries within the rule's look-back window. */
  customerCausedFailures: number;
}

export function needsCustomerHistory(rules: PinRiskRules): boolean {
  return rules.newCustomers || rules.failedDeliveriesAtLeast > 0;
}

export const CONFIRMATION_STATUSES = [
  'PENDING',
  'ACTIVE',
  'CONFIRMED',
  'LOCKED',
  'SUPERSEDED',
] as const;
export type ConfirmationStatus = (typeof CONFIRMATION_STATUSES)[number];

/**
 * Whether a new delivery needs the PIN, decided once at creation (DC-004). Online-paid
 * deliveries always do. A cash delivery does when any configured rule of its market applies:
 * - every cash order of the market;
 * - the cash to collect reaches the market's threshold (no threshold = off);
 * - the customer is not yet established (D-021);
 * - the customer has at least N customer-caused failed deliveries recently.
 * Deterministic: no scoring.
 */
export function pinRequiredFor(input: {
  paymentMethod: 'CASH' | 'ONLINE';
  cashToCollectMinor: bigint;
  cashThresholdMinor: bigint | null;
  rules: PinRiskRules;
  /** Required when {@link needsCustomerHistory}; ignored otherwise. */
  customer: CustomerRisk | null;
}): boolean {
  if (input.paymentMethod === 'ONLINE') return true;
  const { rules, customer } = input;
  if (rules.allCashOrders) return true;
  if (input.cashThresholdMinor !== null && input.cashToCollectMinor >= input.cashThresholdMinor) {
    return true;
  }
  if (!needsCustomerHistory(rules)) return false;
  if (!customer) throw new Error('customer history is required by the PIN risk rules');
  if (rules.newCustomers && !customer.established) return true;
  return (
    rules.failedDeliveriesAtLeast > 0 &&
    customer.customerCausedFailures >= rules.failedDeliveriesAtLeast
  );
}

/** What the courier and the customer see about the handover (never the code itself). */
export type HandoverState =
  | 'NOT_ISSUED' // the customer has not opened their code yet
  | 'ACTIVE'
  | 'EXPIRED' // the customer must ask for a new code
  | 'LOCKED' // too many wrong codes: support only
  | 'CONFIRMED';

export interface ConfirmationSnapshot {
  status: ConfirmationStatus;
  expiresAt: Date | null;
  attempts: number;
  maxAttempts: number;
}

export function handoverState(c: ConfirmationSnapshot, now: Date): HandoverState {
  switch (c.status) {
    case 'PENDING':
      return 'NOT_ISSUED';
    case 'ACTIVE':
      return c.expiresAt !== null && c.expiresAt > now ? 'ACTIVE' : 'EXPIRED';
    case 'LOCKED':
      return 'LOCKED';
    case 'CONFIRMED':
      return 'CONFIRMED';
    case 'SUPERSEDED':
      // Never the current assignment's row; treated as nothing issued.
      return 'NOT_ISSUED';
  }
}

export function attemptsLeft(c: ConfirmationSnapshot): number {
  return Math.max(0, c.maxAttempts - c.attempts);
}

/**
 * Why a courier's code cannot even be compared, or null when it can. Only a comparison against an
 * ACTIVE, unexpired code costs an attempt: nothing can match a code that was never issued, and a
 * locked one is closed for good.
 */
export function pinRefusal(
  state: HandoverState,
): 'PIN_NOT_ISSUED' | 'PIN_EXPIRED' | 'PIN_LOCKED' | null {
  switch (state) {
    case 'NOT_ISSUED':
      return 'PIN_NOT_ISSUED';
    case 'EXPIRED':
      return 'PIN_EXPIRED';
    case 'LOCKED':
      return 'PIN_LOCKED';
    case 'ACTIVE':
    case 'CONFIRMED':
      return null;
  }
}

/**
 * Whether the customer may get a (new) code: not after the handover or a lock, and not more often
 * than the limit fixed on the confirmation (then support confirms the handover).
 */
export function issueRefusal(c: {
  status: ConfirmationStatus;
  issueCount: number;
  maxIssues: number;
}): 'HANDOVER_ALREADY_CONFIRMED' | 'PIN_LOCKED' | 'PIN_NOT_AVAILABLE' | 'PIN_ISSUE_LIMIT' | null {
  switch (c.status) {
    case 'PENDING':
    case 'ACTIVE':
      return c.issueCount >= c.maxIssues ? 'PIN_ISSUE_LIMIT' : null;
    case 'CONFIRMED':
      return 'HANDOVER_ALREADY_CONFIRMED';
    case 'LOCKED':
      return 'PIN_LOCKED';
    case 'SUPERSEDED':
      return 'PIN_NOT_AVAILABLE';
  }
}

/** Context bound into the HMAC, so the same code never hashes alike for two confirmations. */
export function pinHashContext(confirmationId: string): string {
  return `delivery-pin:${confirmationId}`;
}
