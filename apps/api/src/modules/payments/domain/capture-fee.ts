/**
 * The provider's processing fee of a capture that was already applied (T-PAYMENT-007,
 * docs/payment-lifecycle.md §4.7). Pure: no NestJS, Prisma or I/O.
 */
import type { PaymentEvidenceMetadata } from './payment-provider.js';

/** Outbox event: read the provider again for the fee of an applied capture. */
export const CAPTURE_FEE_FOLLOWUP_EVENT = 'payment.fee_followup_requested';

/**
 * Engineering bounds of the automatic follow-up reads (not commercial values). The waits between
 * reads follow the `payments.reconciliation` backoff. The age counts from the first follow-up read,
 * so a capture older than this rule still gets the full window.
 */
export const FEE_FOLLOWUP_MAX_READS = 24;
export const FEE_FOLLOWUP_MAX_AGE_SECONDS = 3 * 24 * 3600;
/** A claimed read is retried after this long when the worker dies before recording it. */
export const FEE_FOLLOWUP_LEASE_SECONDS = 300;

export function feeFollowUpExhausted(reads: number, ageSeconds: number): boolean {
  return reads >= FEE_FOLLOWUP_MAX_READS || ageSeconds >= FEE_FOLLOWUP_MAX_AGE_SECONDS;
}

/** What a capture report must agree with (§4.2 step 2). */
export interface CaptureIdentity {
  attemptId: string;
  paymentId: string;
  orderId: string;
  marketId: string;
  providerMode: string;
  providerAccountRef: string | null;
  currency: string;
}

export interface CaptureReport {
  metadata?: PaymentEvidenceMetadata;
  livemode?: boolean;
  account?: string | null;
  currency?: string;
}

/** Metadata ids, livemode, account and currency: the same checks for a capture and a late fee. */
export function captureIdentityMatches(ours: CaptureIdentity, report: CaptureReport): boolean {
  const m = report.metadata;
  return (
    m?.attemptId === ours.attemptId &&
    m.paymentId === ours.paymentId &&
    m.orderId === ours.orderId &&
    m.marketId === ours.marketId &&
    report.livemode === (ours.providerMode === 'PRODUCTION') &&
    (ours.providerAccountRef === null || report.account === ours.providerAccountRef) &&
    report.currency?.toUpperCase() === ours.currency
  );
}

export type LateFeeDecision =
  /** No fee is recorded yet and this one is in the attempt's currency. */
  | 'RECORD'
  /** The fee already recorded, reported again. */
  | 'SAME'
  /** A recorded fee is never overwritten: a person decides. */
  | 'DIFFERENT'
  /** Another currency is never recorded or posted (D-004: no FX engine). */
  | 'FOREIGN_CURRENCY'
  /** A negative amount is not a fee. */
  | 'UNUSABLE';

export function decideLateFee(
  recorded: { feeMinor: bigint | null; feeCurrency: string | null },
  fee: { amountMinor: bigint; currency: string },
  attemptCurrency: string,
): LateFeeDecision {
  if (fee.amountMinor < 0n) return 'UNUSABLE';
  const currency = fee.currency.toUpperCase();
  if (recorded.feeMinor !== null) {
    return recorded.feeMinor === fee.amountMinor && recorded.feeCurrency === currency
      ? 'SAME'
      : 'DIFFERENT';
  }
  return currency === attemptCurrency ? 'RECORD' : 'FOREIGN_CURRENCY';
}
