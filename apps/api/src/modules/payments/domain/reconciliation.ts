/**
 * Reconciliation rules (ADR-0036 §7, docs/payment-lifecycle.md §7; T-PAYMENT-005). Pure: no NestJS,
 * Prisma or provider SDK. An unconfirmed outcome is never guessed: these rules only decide when to
 * look again, when a person must be told, and when "not found at the provider" may be proposed.
 */

/** Policy `payments.reconciliation` (§9.1; the thresholds are D-033 proposals). */
export interface ReconciliationSettings {
  firstDelaySeconds: number;
  /** The backoff multiplier in basis points: 20000 doubles each time. */
  multiplierBps: number;
  maxDelaySeconds: number;
  escalateAfterChecks: number;
  escalateAfterSeconds: number;
  attemptPendingSeconds: number;
  refundPendingSeconds: number;
  idempotencyReplayWindowSeconds: number;
  providerNotFoundMinAgeSeconds: number;
  notFoundConfirmations: number;
  sweepSeconds: number;
}

/** The kinds a check can answer. Every other kind is informational or needs a person. */
export const CHECKABLE_CASE_KINDS = [
  'ATTEMPT_CREATE_UNKNOWN',
  'ATTEMPT_UNKNOWN',
  'REFUND_UNKNOWN',
] as const;
export type CheckableCaseKind = (typeof CHECKABLE_CASE_KINDS)[number];
export const isCheckableKind = (kind: string): kind is CheckableCaseKind =>
  (CHECKABLE_CASE_KINDS as readonly string[]).includes(kind);

/**
 * What a person may also ask the provider about, though the job does not: a fee that was not
 * reported within the automatic bounds (§4.7).
 */
export const RECHECKABLE_CASE_KINDS = [...CHECKABLE_CASE_KINDS, 'FEE_NOT_REPORTED'] as const;
export const isRecheckableKind = (kind: string): boolean =>
  (RECHECKABLE_CASE_KINDS as readonly string[]).includes(kind);

/**
 * What one provider read said.
 * - CONFIRMED: definitive evidence was applied (or the subject already is certain).
 * - PENDING: the provider holds the object, but it is not final.
 * - NOT_FOUND: the provider holds nothing for it (an exhaustive search, not a timeout).
 * - INCONCLUSIVE: no definitive answer (eventual consistency, truncation, an unreadable state).
 * - ERROR: the read itself failed.
 */
export type CheckResult = 'CONFIRMED' | 'PENDING' | 'NOT_FOUND' | 'INCONCLUSIVE' | 'ERROR';

const JITTER = 0.1;
/** Not-found confirmations only count when they are this far apart (§7.4). */
export const NOT_FOUND_MIN_SPACING_SECONDS = 3600;

/**
 * `min(max, first × multiplier^(checkCount−1))` with ±10 % jitter, never above `max`.
 * `random` is in [0, 1).
 */
export function nextCheckDelaySeconds(
  checkCount: number,
  s: Pick<ReconciliationSettings, 'firstDelaySeconds' | 'multiplierBps' | 'maxDelaySeconds'>,
  random: number,
): number {
  let delay = Math.min(s.firstDelaySeconds, s.maxDelaySeconds);
  const factor = s.multiplierBps / 10_000;
  for (let i = 1; i < checkCount && delay < s.maxDelaySeconds; i += 1) delay *= factor;
  delay = Math.min(delay, s.maxDelaySeconds);
  const jittered = Math.round(delay * (1 + (random * 2 - 1) * JITTER));
  return Math.max(1, Math.min(jittered, s.maxDelaySeconds));
}

/** §2.6: OPEN → ESCALATED at either threshold. Count and age only grow, so it never goes back. */
export function shouldEscalate(
  checkCount: number,
  ageSeconds: number,
  s: Pick<ReconciliationSettings, 'escalateAfterChecks' | 'escalateAfterSeconds'>,
): boolean {
  return checkCount >= s.escalateAfterChecks || ageSeconds >= s.escalateAfterSeconds;
}

export interface RecordedCheck {
  result: CheckResult;
  at: Date;
}

/**
 * How many not-found answers count towards a proposal: looking back from the newest check, over
 * the unbroken run of NOT_FOUND results, counting those at least an hour apart. Any other result
 * (including a failed read) ends the run.
 */
export function notFoundConfirmationCount(checks: readonly RecordedCheck[]): number {
  let counted = 0;
  let last: number | null = null;
  for (let i = checks.length - 1; i >= 0; i -= 1) {
    const check = checks[i]!;
    if (check.result !== 'NOT_FOUND') break;
    const at = check.at.getTime();
    if (last === null || last - at >= NOT_FOUND_MIN_SPACING_SECONDS * 1000) {
      counted += 1;
      last = at;
    }
  }
  return counted;
}

export type NotFoundRefusal =
  'CASE_NOT_ESCALATED' | 'CASE_TOO_YOUNG' | 'CASE_NOT_ENOUGH_NOT_FOUND_CHECKS';

/** §7.4 guard rails that need no provider call. `null` = a proposal may go on to the fresh check. */
export function notFoundRefusal(
  f: {
    escalated: boolean;
    ageSeconds: number;
    checks: readonly RecordedCheck[];
  },
  s: Pick<ReconciliationSettings, 'providerNotFoundMinAgeSeconds' | 'notFoundConfirmations'>,
): NotFoundRefusal | null {
  if (!f.escalated) return 'CASE_NOT_ESCALATED';
  if (f.ageSeconds < s.providerNotFoundMinAgeSeconds) return 'CASE_TOO_YOUNG';
  if (notFoundConfirmationCount(f.checks) < s.notFoundConfirmations) {
    return 'CASE_NOT_ENOUGH_NOT_FOUND_CHECKS';
  }
  return null;
}

/** A provider code as short, printable text: anything else could carry personal data. */
export function sanitizeCode(code: string): string {
  return /^[A-Za-z0-9_.:-]{1,64}$/.test(code) ? code : 'UNREADABLE';
}
