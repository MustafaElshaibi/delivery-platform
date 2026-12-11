import { DomainError } from '../../../common/errors/domain-error.js';
import { ACCOUNT_CATALOGUE, type AccountCode } from '../../ledger/account-catalogue.public.js';

/**
 * Online payment postings P1, P2 and P3 (docs/payment-lifecycle.md §8). Development proposal: not
 * reviewed by an accountant, not for real money (D-012/D-013). Pure: amounts in, lines out.
 * Refund and unapplied-receipt postings (P4–P11) arrive with S4.
 */

export type OnlineAccountCode = Extract<
  AccountCode,
  | 'payment_provider_clearing'
  | 'customer_prepayments'
  | 'expense_processing_fees'
  | 'expense_platform_discount'
  | 'merchant_payable'
  | 'revenue_commission'
  | 'revenue_delivery_fee'
>;

export interface OnlineLine {
  code: OnlineAccountCode;
  /** The merchant the account belongs to; null for platform accounts. */
  ownerId: string | null;
  side: 'DEBIT' | 'CREDIT';
  amountMinor: bigint;
}

export const ONLINE_KINDS = {
  captured: 'online.captured',
  providerFee: 'online.provider_fee',
  orderCompleted: 'online.order_completed',
} as const;

export const onlinePostingRefused = (issue: string) =>
  new DomainError(
    'RULE_VIOLATION',
    'ONLINE_POSTING_UNSUPPORTED',
    'This online order cannot be recorded in the books yet.',
    [{ issue }],
  );

const line = (
  code: OnlineAccountCode,
  ownerId: string | null,
  side: 'DEBIT' | 'CREDIT',
  amountMinor: bigint,
): OnlineLine[] => (amountMinor > 0n ? [{ code, ownerId, side, amountMinor }] : []);

/** Owner and normal side come from the one ledger catalogue (ADR-0034). */
export function onlineAccount(code: OnlineAccountCode) {
  return ACCOUNT_CATALOGUE[code];
}

/** P1: a PRIMARY capture. Dr payment_provider_clearing / Cr customer_prepayments. */
export function capturedLines(capturedMinor: bigint): OnlineLine[] {
  if (capturedMinor <= 0n) throw onlinePostingRefused('a capture must be positive');
  return [
    ...line('payment_provider_clearing', null, 'DEBIT', capturedMinor),
    ...line('customer_prepayments', null, 'CREDIT', capturedMinor),
  ];
}

/** P2: the provider fee, in the attempt's currency. Dr expense_processing_fees / Cr clearing. */
export function providerFeeLines(feeMinor: bigint): OnlineLine[] {
  if (feeMinor < 0n) throw onlinePostingRefused('a fee cannot be negative');
  return [
    ...line('expense_processing_fees', null, 'DEBIT', feeMinor),
    ...line('payment_provider_clearing', null, 'CREDIT', feeMinor),
  ];
}

export interface OnlineCompletedInput {
  deliveryMode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM';
  merchantId: string;
  /** B: products and options after merchant-funded discounts. */
  commissionBaseMinor: bigint;
  /** C: commission on B. */
  commissionMinor: bigint;
  /** Dp: platform-funded discounts. */
  platformDiscountMinor: bigint;
  /** F: delivery fee. */
  deliveryFeeMinor: bigint;
  serviceFeeMinor: bigint;
  taxMinor: bigint;
  /** E: exact payable (online uses it unrounded). */
  exactPayableMinor: bigint;
  /** The PRIMARY captured amount still held as a prepayment for this order. */
  openPrepaymentMinor: bigint;
}

/**
 * P3: the order is delivered. Dr customer_prepayments E; Dr expense_platform_discount Dp;
 * Cr merchant_payable B − C; Cr revenue_commission C; Cr revenue_delivery_fee F.
 * Fails closed on anything these rules do not cover yet (same guards as the cash postings), and
 * when the open prepayment is not exactly the effective payable (a revision refund is S6).
 */
export function orderCompletedLines(i: OnlineCompletedInput): OnlineLine[] {
  if (i.deliveryMode !== 'PLATFORM_ONLY') {
    throw onlinePostingRefused(`delivery mode ${i.deliveryMode} (merchant couriers) is not built`);
  }
  if (i.serviceFeeMinor !== 0n || i.taxMinor !== 0n) {
    throw onlinePostingRefused('service fees and taxes have no approved accounts');
  }
  if (
    [
      i.commissionBaseMinor,
      i.commissionMinor,
      i.platformDiscountMinor,
      i.deliveryFeeMinor,
      i.exactPayableMinor,
    ].some((v) => v < 0n)
  ) {
    throw onlinePostingRefused('negative amount in the snapshot');
  }
  if (i.commissionMinor > i.commissionBaseMinor) {
    throw onlinePostingRefused('commission exceeds its base');
  }
  if (
    i.exactPayableMinor !==
    i.commissionBaseMinor - i.platformDiscountMinor + i.deliveryFeeMinor
  ) {
    throw onlinePostingRefused('the order totals do not add up');
  }
  if (i.openPrepaymentMinor !== i.exactPayableMinor) {
    throw onlinePostingRefused('the open prepayment differs from the effective payable');
  }
  return [
    ...line('customer_prepayments', null, 'DEBIT', i.exactPayableMinor),
    ...line('expense_platform_discount', null, 'DEBIT', i.platformDiscountMinor),
    ...line('merchant_payable', i.merchantId, 'CREDIT', i.commissionBaseMinor - i.commissionMinor),
    ...line('revenue_commission', null, 'CREDIT', i.commissionMinor),
    ...line('revenue_delivery_fee', null, 'CREDIT', i.deliveryFeeMinor),
  ];
}
