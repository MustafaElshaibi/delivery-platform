/**
 * Input of the online completion posting P3 (docs/payment-lifecycle.md §8). The lines themselves
 * are the registry rule `online.order_completed.platform_courier` (ledger/domain/posting-rules/
 * online-rules.ts, T-SETTLEMENT-002 R9); this module keeps only the order snapshot's shape.
 */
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
