/**
 * Payout reconciliation rules (settlement-lifecycle §5.3; the shape of payments/reconciliation, kept
 * here so the settlement module imports nothing of payments). Pure: no NestJS, Prisma or provider.
 * An unconfirmed outcome is never guessed: these rules only decide when to look again, when Finance
 * is told, and when "not found at the provider" may be proposed.
 */

/** Policy `settlement.reconciliation` (§8.1). */
export interface PayoutReconciliationSettings {
  notFoundMinAgeSeconds: number;
  firstDelaySeconds: number;
  /** The backoff multiplier in basis points: 20000 doubles each time. */
  multiplierBps: number;
  maxDelaySeconds: number;
  escalateAfterChecks: number;
  escalateAfterSeconds: number;
  processingStaleSeconds: number;
  notFoundConfirmations: number;
  sweepSeconds: number;
  /** A provider call that has not answered by then counts as UNKNOWN. */
  providerTimeoutSeconds: number;
}

/** The kinds a provider read can answer; every other kind needs a person. */
export const CHECKABLE_CASE_KINDS = ['UNKNOWN_OUTCOME', 'PROCESSING_STALE'] as const;

export type CheckResult =
  'CONFIRMED' | 'PENDING' | 'NOT_FOUND' | 'INCONCLUSIVE' | 'ERROR' | 'MISMATCH';

const JITTER = 0.1;
/** Not-found confirmations only count when they are this far apart (§5.3). */
export const NOT_FOUND_MIN_SPACING_SECONDS = 3600;

/** `min(max, first × multiplier^(checks−1))` with ±10 % jitter, never above `max`. `random` ∈ [0, 1). */
export function nextCheckDelaySeconds(
  checkCount: number,
  s: Pick<PayoutReconciliationSettings, 'firstDelaySeconds' | 'multiplierBps' | 'maxDelaySeconds'>,
  random: number,
): number {
  let delay = Math.min(s.firstDelaySeconds, s.maxDelaySeconds);
  const factor = s.multiplierBps / 10_000;
  for (let i = 1; i < checkCount && delay < s.maxDelaySeconds; i += 1) delay *= factor;
  delay = Math.min(delay, s.maxDelaySeconds);
  const jittered = Math.round(delay * (1 + (random * 2 - 1) * JITTER));
  return Math.max(1, Math.min(jittered, s.maxDelaySeconds));
}

/** Escalate at either threshold. Count and age only grow, so it never goes back. */
export function shouldEscalate(
  checkCount: number,
  ageSeconds: number,
  s: Pick<PayoutReconciliationSettings, 'escalateAfterChecks' | 'escalateAfterSeconds'>,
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
 * (including a failed read) ends the run. `checks` is oldest first.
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

export type NotFoundRefusal = 'PAYOUT_TOO_YOUNG' | 'NOT_ENOUGH_NOT_FOUND_CHECKS';

/**
 * §5.3 guard rails that need no provider call. `ageSeconds` is the time since the provider call
 * began (provider payouts are measured from there, the earliest the provider could have acted).
 */
export function notFoundRefusal(
  f: { ageSeconds: number; checks: readonly RecordedCheck[] },
  s: Pick<PayoutReconciliationSettings, 'notFoundMinAgeSeconds' | 'notFoundConfirmations'>,
): NotFoundRefusal | null {
  if (f.ageSeconds < s.notFoundMinAgeSeconds) return 'PAYOUT_TOO_YOUNG';
  if (notFoundConfirmationCount(f.checks) < s.notFoundConfirmations) {
    return 'NOT_ENOUGH_NOT_FOUND_CHECKS';
  }
  return null;
}
