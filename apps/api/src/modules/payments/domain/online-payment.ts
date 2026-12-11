/**
 * Online payment states, ranking and decisions (ADR-0036, docs/payment-lifecycle.md §2 and §4.2).
 * Pure: no NestJS, Prisma or I/O. The database triggers enforce the same edges again.
 */

export type AttemptStatus =
  | 'CREATED'
  | 'REQUIRES_ACTION'
  | 'PENDING'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'EXPIRED'
  | 'VOIDED'
  | 'UNKNOWN';

export type ObligationStatus =
  | 'PENDING'
  | 'REQUIRES_ACTION'
  | 'AUTHORIZED'
  | 'CAPTURED'
  | 'FAILED'
  | 'EXPIRED'
  | 'VOIDED'
  | 'UNKNOWN';

/** An attempt in one of these states blocks a new attempt (the one-live-attempt index). */
export const LIVE_ATTEMPT_STATUSES: readonly AttemptStatus[] = [
  'CREATED',
  'REQUIRES_ACTION',
  'PENDING',
  'AUTHORIZED',
  'UNKNOWN',
];

/** An obligation in one of these states can still be paid. */
export const OPEN_OBLIGATION_STATUSES: readonly ObligationStatus[] = [
  'PENDING',
  'REQUIRES_ACTION',
  'UNKNOWN',
  'AUTHORIZED',
];

const TERMINAL_ATTEMPT: readonly AttemptStatus[] = ['CAPTURED', 'FAILED', 'EXPIRED', 'VOIDED'];
export const isTerminalAttempt = (s: AttemptStatus): boolean => TERMINAL_ATTEMPT.includes(s);
export const isLiveAttempt = (s: AttemptStatus): boolean => LIVE_ATTEMPT_STATUSES.includes(s);

/** §2.2 ranking: CREATED/UNKNOWN 0 < REQUIRES_ACTION 1 < PENDING 2 < AUTHORIZED 3 < terminal 4. */
export function attemptRank(s: AttemptStatus): number {
  switch (s) {
    case 'CREATED':
    case 'UNKNOWN':
      return 0;
    case 'REQUIRES_ACTION':
      return 1;
    case 'PENDING':
      return 2;
    case 'AUTHORIZED':
      return 3;
    default:
      return 4;
  }
}

/** What a provider (or our own read of it) tells us about one attempt. */
export type ObservationKind = 'REQUIRES_ACTION' | 'PENDING' | 'CAPTURED' | 'EXPIRED' | 'FAILED';

export type ObservationDecision =
  /** Apply: move the attempt through `steps` (each a valid §2.2 edge), in order. */
  | { kind: 'APPLY'; steps: readonly AttemptStatus[] }
  /** The attempt is already at or beyond this observation: nothing changes. */
  | { kind: 'STALE' }
  /** The same terminal observation again. */
  | { kind: 'DUPLICATE' }
  /** A terminal observation that disagrees with the recorded terminal state (not applied). */
  | { kind: 'CONFLICT' }
  /** A capture on an attempt that is already CAPTURED: a second payment (§12a 2). */
  | { kind: 'SECOND_CAPTURE' }
  /** A capture after we recorded an end (A12): always UNAPPLIED. */
  | { kind: 'LATE_CAPTURE' };

/**
 * §2.2: which attempt transitions an observation causes. A capture or processing observation on
 * a CREATED attempt (the create response was lost) goes through UNKNOWN: CREATED → UNKNOWN is the
 * A3 edge the database allows, and the observation then moves on.
 */
export function decideObservation(
  current: AttemptStatus,
  observation: ObservationKind,
): ObservationDecision {
  if (observation === 'CAPTURED') {
    if (current === 'CAPTURED') return { kind: 'SECOND_CAPTURE' };
    if (current === 'EXPIRED' || current === 'FAILED' || current === 'VOIDED') {
      return { kind: 'LATE_CAPTURE' };
    }
    return {
      kind: 'APPLY',
      steps: current === 'CREATED' ? ['UNKNOWN', 'CAPTURED'] : ['CAPTURED'],
    };
  }
  if (isTerminalAttempt(current)) {
    // §2.2: a lower-ranked (in-progress) report that arrives late is stale, not a disagreement.
    if (observation === 'REQUIRES_ACTION' || observation === 'PENDING') return stale();
    return observation === current ? { kind: 'DUPLICATE' } : { kind: 'CONFLICT' };
  }
  if (observation === 'REQUIRES_ACTION') {
    return attemptRank(current) < 1 ? { kind: 'APPLY', steps: ['REQUIRES_ACTION'] } : stale();
  }
  if (observation === 'PENDING') {
    if (attemptRank(current) >= 2) return stale();
    return {
      kind: 'APPLY',
      steps: current === 'CREATED' ? ['UNKNOWN', 'PENDING'] : ['PENDING'],
    };
  }
  if (observation === 'EXPIRED') {
    // A8: only an attempt the provider could have opened a session for.
    return current === 'CREATED' ? stale() : { kind: 'APPLY', steps: ['EXPIRED'] };
  }
  // FAILED (A9): the payment ended unsuccessfully with no open session. A decline inside Checkout
  // does not fail the attempt, so REQUIRES_ACTION ignores it.
  return current === 'PENDING' || current === 'UNKNOWN'
    ? { kind: 'APPLY', steps: ['FAILED'] }
    : stale();
}

const stale = (): ObservationDecision => ({ kind: 'STALE' });

/**
 * The obligation mirrors its live attempt (O2–O4); a provider-confirmed end of the attempt while
 * the window is open returns it to PENDING (O3). Returns null when nothing changes.
 */
export function obligationAfterAttempt(
  attempt: AttemptStatus,
  obligation: ObligationStatus,
): ObligationStatus | null {
  if (!OPEN_OBLIGATION_STATUSES.includes(obligation) || obligation === 'AUTHORIZED') return null;
  let target: ObligationStatus | null = null;
  if (attempt === 'REQUIRES_ACTION') target = 'REQUIRES_ACTION';
  else if (attempt === 'PENDING') target = 'PENDING';
  else if (attempt === 'UNKNOWN') target = 'UNKNOWN';
  else if (attempt === 'EXPIRED' || attempt === 'FAILED') target = 'PENDING';
  return target !== null && target !== obligation ? target : null;
}

export type UnappliedCaseKind = 'UNAPPLIED_CAPTURE' | 'AMOUNT_MISMATCH' | 'STATE_CONFLICT';

export type CaptureDecision =
  { role: 'PRIMARY' } | { role: 'UNAPPLIED'; caseKind: UnappliedCaseKind; reason: string };

export interface CaptureFacts {
  /** metadata ids, livemode, account and currency all matched (§4.2 step 2). */
  identityOk: boolean;
  amountMinor: bigint;
  attemptAmountMinor: bigint;
  /** The payment already has a PRIMARY attempt. */
  primaryExists: boolean;
  /** This attempt was already ended (EXPIRED/FAILED/VOIDED) when the capture arrived (A12). */
  attemptEnded: boolean;
  obligation: ObligationStatus;
  orderStatus: string;
}

/**
 * §4.2 steps 4–5: PRIMARY only when every guard holds; anything else is recorded UNAPPLIED and
 * never touches the obligation or the order (D-005: a late capture never reopens an order).
 */
export function decideCapture(f: CaptureFacts): CaptureDecision {
  if (!f.identityOk) {
    return { role: 'UNAPPLIED', caseKind: 'AMOUNT_MISMATCH', reason: 'IDENTITY_MISMATCH' };
  }
  if (f.amountMinor !== f.attemptAmountMinor) {
    return { role: 'UNAPPLIED', caseKind: 'AMOUNT_MISMATCH', reason: 'AMOUNT_MISMATCH' };
  }
  if (f.primaryExists) {
    return { role: 'UNAPPLIED', caseKind: 'STATE_CONFLICT', reason: 'SECOND_CAPTURE' };
  }
  if (
    f.attemptEnded ||
    !OPEN_OBLIGATION_STATUSES.includes(f.obligation) ||
    f.orderStatus !== 'AWAITING_PAYMENT'
  ) {
    return { role: 'UNAPPLIED', caseKind: 'UNAPPLIED_CAPTURE', reason: 'LATE_CAPTURE' };
  }
  return { role: 'PRIMARY' };
}

/** §4.4: an order whose payment window closed (deadline, then grace). Pure clock arithmetic. */
export function paymentWindowState(
  now: Date,
  deadline: Date,
  graceSeconds: number,
): 'OPEN' | 'GRACE' | 'CLOSED' {
  if (now.getTime() < deadline.getTime()) return 'OPEN';
  return now.getTime() < deadline.getTime() + graceSeconds * 1000 ? 'GRACE' : 'CLOSED';
}
