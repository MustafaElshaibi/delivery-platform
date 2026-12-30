/**
 * Cash refunds (ADR-0036 §6.4, S7; D-012, D-043). Pure. The refunds row is the liability; a
 * disbursement says how it was paid back. Two sources: the overpayment a courier kept and handed
 * in, and an approved claim for a wrong or missing item (T-PAYMENT-009, D-173). Repaying a failed
 * provider refund in cash is D-031 (open).
 */

export const CASH_OVERPAYMENT_REASON = 'CASH_OVERPAYMENT_KEPT';
export const ITEM_CLAIM_REASON = 'ITEM_CLAIM';

export const DISBURSEMENT_CHANNELS = ['CASH_HANDOVER', 'BANK_TRANSFER'] as const;
export type DisbursementChannel = (typeof DISBURSEMENT_CHANNELS)[number];
export type DisbursementStatus = 'RECORDED' | 'CONFIRMED' | 'REJECTED';

export interface PayableAmount {
  /** What the customer receives. */
  paidMinor: bigint;
  /** The platform's loss: paid − refund amount. */
  roundingMinor: bigint;
  incrementMinor: bigint;
}

/**
 * D-043: a cash handover is rounded UP to the market's cash increment, in the customer's favour;
 * a bank transfer is exact.
 */
export function payableFor(
  channel: DisbursementChannel,
  amountMinor: bigint,
  marketIncrementMinor: bigint,
): PayableAmount {
  const incrementMinor = channel === 'CASH_HANDOVER' ? marketIncrementMinor : 1n;
  if (amountMinor <= 0n || incrementMinor <= 0n) {
    throw new RangeError('amount and increment must be positive');
  }
  const paidMinor = ((amountMinor + incrementMinor - 1n) / incrementMinor) * incrementMinor;
  return { paidMinor, roundingMinor: paidMinor - amountMinor, incrementMinor };
}

/**
 * The overpayment not yet booked as a liability: collected − due − the root cash refunds in ANY
 * status (a failed one keeps its liability, so only a superseding refund continues it).
 */
export function openOverpaymentMinor(
  collectedMinor: bigint,
  expectedMinor: bigint,
  bookedMinor: bigint,
): bigint {
  const left = collectedMinor - expectedMinor - bookedMinor;
  return left > 0n ? left : 0n;
}
