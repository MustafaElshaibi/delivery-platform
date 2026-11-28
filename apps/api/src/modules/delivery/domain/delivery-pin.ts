/**
 * Delivery confirmation PIN rules (T-DELIVERY-009, D-025, ADR-0018). Pure: no NestJS, Prisma or
 * crypto here. The PIN confirms the handover only; cash collection is checked separately.
 */

/** Four digits, as the customer reads them out (TR-C05). */
export const PIN_DIGITS = 4;
export const PIN_PATTERN = /^[0-9]{4}$/;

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
 * deliveries always do; cash deliveries only when the market has a threshold and the cash to
 * collect reaches it (the configurable higher-risk cash rule; no threshold = off).
 */
export function pinRequiredFor(input: {
  paymentMethod: 'CASH' | 'ONLINE';
  cashToCollectMinor: bigint;
  cashThresholdMinor: bigint | null;
}): boolean {
  if (input.paymentMethod === 'ONLINE') return true;
  return input.cashThresholdMinor !== null && input.cashToCollectMinor >= input.cashThresholdMinor;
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

/** Whether the customer may get a (new) code: not after the handover or a lock. */
export function issueRefusal(
  status: ConfirmationStatus,
): 'HANDOVER_ALREADY_CONFIRMED' | 'PIN_LOCKED' | 'PIN_NOT_AVAILABLE' | null {
  switch (status) {
    case 'PENDING':
    case 'ACTIVE':
      return null;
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
