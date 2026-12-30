/**
 * Refund rules (ADR-0036 §2.3, §2.4, §6; T-PAYMENT-004). Pure: no NestJS, Prisma or provider SDK.
 * Money is bigint minor units. The database (guard and counters triggers) enforces the same rules;
 * this module lets services refuse early with a clean error and lets the tests state them once.
 */

export type RefundStatus = 'REQUESTED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';
export type RefundLiability =
  | 'PREPAYMENT'
  | 'COMPLETED'
  | 'UNAPPLIED_IDENTIFIED'
  | 'UNAPPLIED_RECEIPT'
  | 'CASH_OVERPAYMENT'
  | 'ITEM_CLAIM';

export const AUTOMATIC_REASONS = [
  'ORDER_CANCELLED',
  'ORDER_REJECTED',
  'ORDER_EXPIRED',
  'UNAPPLIED_CAPTURE',
  'AMENDMENT_REDUCTION',
  'STAFF_CANCELLATION',
  'FULFILMENT_FAILED',
] as const;
export type AutomaticReason = (typeof AUTOMATIC_REASONS)[number];

/** §6.2: UX and reporting categories, not policy. */
export const MANUAL_REASONS = [
  'ITEM_MISSING',
  'ITEM_DAMAGED',
  'WRONG_ITEM',
  'QUALITY_COMPLAINT',
  'LATE_DELIVERY',
  'FULFILMENT_FAILED',
  'DUPLICATE_CHARGE_REVIEW',
  'GOODWILL',
  'OTHER',
] as const;
export type ManualReason = (typeof MANUAL_REASONS)[number];

/** Outbox event that starts the provider call (`payments.refund-execute`). */
export const REFUND_REQUESTED_EVENT = 'refund.requested';

/** Manual proposals older than this are cancelled by the system (`payments.refunds.proposalExpiryHours`, default 72). */
export const PROPOSAL_EXPIRY_HOURS = 72;

/** Remaining refundable money on one attempt (§6.3). */
export function refundableMinor(capturedMinor: bigint, refundReservedMinor: bigint): bigint {
  const left = capturedMinor - refundReservedMinor;
  return left > 0n ? left : 0n;
}

/**
 * How much one manual online proposal may ask for against the order's own payment, or why none may
 * be made. The proposal refuses with this, and the staff read shows it: one rule, no second sum.
 * Waiting proposals reserve nothing, so they do not lower it.
 */
export function manualRefundLimit(
  orderStatus: string,
  attempt: {
    status: string;
    captureRole: string | null;
    capturedMinor: bigint;
    refundReservedMinor: bigint;
  },
): { refusal: 'NOT_OWN_CAPTURE' | 'ORDER_OPEN' } | { limitMinor: bigint } {
  if (attempt.status !== 'CAPTURED' || attempt.captureRole !== 'PRIMARY') {
    return { refusal: 'NOT_OWN_CAPTURE' };
  }
  if (!MANUAL_REFUND_ORDER_STATUSES.includes(orderStatus)) return { refusal: 'ORDER_OPEN' };
  return { limitMinor: refundableMinor(attempt.capturedMinor, attempt.refundReservedMinor) };
}

/** The order-closed cause that maps to an automatic refund reason (D-007). */
export function automaticReasonForClose(to: string, reasonCode: string | null): AutomaticReason {
  if (reasonCode === 'FULFILLMENT_FAILED' || reasonCode === 'FULFILMENT_FAILED') {
    return 'FULFILMENT_FAILED';
  }
  if (to === 'REJECTED') return 'ORDER_REJECTED';
  if (to === 'EXPIRED') return 'ORDER_EXPIRED';
  if (
    reasonCode &&
    /^(STAFF|CUSTOMER_ASKED_SUPPORT$|STORE_CANNOT_FULFIL$|NO_COURIER|DUPLICATE_ORDER$|SUSPECTED_FRAUD$|OTHER$)/.test(
      reasonCode,
    )
  ) {
    return 'STAFF_CANCELLATION';
  }
  return 'ORDER_CANCELLED';
}

export type RefundObservationKind = 'SUCCEEDED' | 'FAILED' | 'PENDING';

export type RefundDecision =
  | { kind: 'APPLY'; to: 'SUCCEEDED' | 'FAILED' }
  | { kind: 'NOOP' }
  | { kind: 'DUPLICATE' }
  /** Provider says succeeded for a refund we have not yet started: retry the event later. */
  | { kind: 'DEFER' }
  /** Succeeded at the provider after we recorded FAILED: money moved; a person decides (D-030). */
  | { kind: 'CASE'; caseKind: 'STATE_CONFLICT' | 'REFUND_FAILED_AFTER_SUCCESS'; reason: string };

/**
 * §2.3: SUCCEEDED only from provider evidence; there is no R6 until D-030 is approved. A late
 * success after FAILED, or a late failure after SUCCEEDED, changes no state and opens a case.
 */
export function decideRefundObservation(
  current: RefundStatus,
  observed: RefundObservationKind,
): RefundDecision {
  if (current === 'SUCCEEDED') {
    if (observed === 'SUCCEEDED') return { kind: 'DUPLICATE' };
    if (observed === 'FAILED') {
      return {
        kind: 'CASE',
        caseKind: 'REFUND_FAILED_AFTER_SUCCESS',
        reason: 'FAILED_AFTER_SUCCESS',
      };
    }
    return { kind: 'NOOP' };
  }
  if (current === 'FAILED') {
    if (observed === 'FAILED') return { kind: 'DUPLICATE' };
    if (observed === 'SUCCEEDED') {
      return { kind: 'CASE', caseKind: 'STATE_CONFLICT', reason: 'SUCCEEDED_AFTER_FAILED' };
    }
    return { kind: 'NOOP' };
  }
  if (observed === 'PENDING') return { kind: 'NOOP' };
  if (current === 'REQUESTED' && observed === 'SUCCEEDED') return { kind: 'DEFER' };
  return { kind: 'APPLY', to: observed };
}

/** Statuses whose reserve is still held (a FAILED refund released it). */
export const RESERVING_STATUSES: readonly RefundStatus[] = [
  'REQUESTED',
  'PROCESSING',
  'UNKNOWN',
  'SUCCEEDED',
];

/** Order statuses that allow a manual proposal (§6.2): completed, or ended with a captured payment. */
export const MANUAL_REFUND_ORDER_STATUSES: readonly string[] = [
  'COMPLETED',
  'CANCELLED',
  'REJECTED',
  'EXPIRED',
  'FULFILLMENT_FAILED',
];

/** P9 parts, all stated by the approver (D-032: no default). */
export interface RefundAllocation {
  merchantPayableReversalMinor: bigint;
  commissionReversalMinor: bigint;
  deliveryFeeReversalMinor: bigint;
  platformDiscountReversalMinor: bigint;
  platformAbsorbedMinor: bigint;
}

/** True when the parts balance: debits equal the refund plus the discount reversal. */
export function allocationBalances(refundMinor: bigint, a: RefundAllocation): boolean {
  const parts = [
    a.merchantPayableReversalMinor,
    a.commissionReversalMinor,
    a.deliveryFeeReversalMinor,
    a.platformDiscountReversalMinor,
    a.platformAbsorbedMinor,
  ];
  if (parts.some((v) => v < 0n)) return false;
  return (
    a.merchantPayableReversalMinor +
      a.commissionReversalMinor +
      a.deliveryFeeReversalMinor +
      a.platformAbsorbedMinor ===
    refundMinor + a.platformDiscountReversalMinor
  );
}
