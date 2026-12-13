import type { AccountCode } from '../../ledger/account-catalogue.public.js';
import type { Side } from './statement.js';

export interface NormalisationLine {
  code: Extract<AccountCode, 'merchant_payable' | 'merchant_receivable'>;
  side: Side;
  amountMinor: bigint;
}

/**
 * The offset a merchant statement needs at approval (settlement-lifecycle §4.4, N11): it moves the
 * whole position into `merchant_payable` (net ≥ 0) or `merchant_receivable` (net < 0).
 * `payableMinor` is the statement's attributable merchant_payable (Cr − Dr) and `receivableMinor`
 * its merchant_receivable (Dr − Cr). The result is what leaves the account that must end at zero:
 * positive = Dr payable / Cr receivable, negative = the reverse, zero = nothing to post.
 */
export function normalisationOffset(payableMinor: bigint, receivableMinor: bigint): bigint {
  return payableMinor - receivableMinor < 0n ? payableMinor : receivableMinor;
}

/** The two lines of the offset (the rule `settlement.normalised.merchant` posts the same). */
export function normalisationLines(
  payableMinor: bigint,
  receivableMinor: bigint,
): NormalisationLine[] {
  const move = normalisationOffset(payableMinor, receivableMinor);
  if (move === 0n) return [];
  const amountMinor = move < 0n ? -move : move;
  // Positive: debit payable, credit receivable (both accounts shrink). Negative: the reverse.
  return [
    { code: 'merchant_payable', side: move > 0n ? 'DEBIT' : 'CREDIT', amountMinor },
    { code: 'merchant_receivable', side: move > 0n ? 'CREDIT' : 'DEBIT', amountMinor },
  ];
}
