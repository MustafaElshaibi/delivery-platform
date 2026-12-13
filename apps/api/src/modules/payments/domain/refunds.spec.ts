import {
  allocationBalances,
  automaticReasonForClose,
  decideRefundObservation,
  refundableMinor,
} from './refunds.js';

describe('refund rules (ADR-0036 §2.3)', () => {
  it('refundable never goes negative', () => {
    expect(refundableMinor(1000n, 400n)).toBe(600n);
    expect(refundableMinor(1000n, 1000n)).toBe(0n);
    expect(refundableMinor(1000n, 1200n)).toBe(0n);
  });

  it('applies provider evidence from the in-flight states', () => {
    for (const s of ['PROCESSING', 'UNKNOWN'] as const) {
      expect(decideRefundObservation(s, 'SUCCEEDED')).toEqual({ kind: 'APPLY', to: 'SUCCEEDED' });
      expect(decideRefundObservation(s, 'FAILED')).toEqual({ kind: 'APPLY', to: 'FAILED' });
      expect(decideRefundObservation(s, 'PENDING')).toEqual({ kind: 'NOOP' });
    }
  });

  it('never marks a refund we have not started as succeeded', () => {
    expect(decideRefundObservation('REQUESTED', 'SUCCEEDED')).toEqual({ kind: 'DEFER' });
    expect(decideRefundObservation('REQUESTED', 'FAILED')).toEqual({ kind: 'APPLY', to: 'FAILED' });
  });

  it('has no R6: a late failure after success, and a late success after failure, are cases', () => {
    expect(decideRefundObservation('SUCCEEDED', 'FAILED')).toMatchObject({
      kind: 'CASE',
      caseKind: 'REFUND_FAILED_AFTER_SUCCESS',
    });
    expect(decideRefundObservation('FAILED', 'SUCCEEDED')).toMatchObject({
      kind: 'CASE',
      caseKind: 'STATE_CONFLICT',
    });
    expect(decideRefundObservation('SUCCEEDED', 'SUCCEEDED')).toEqual({ kind: 'DUPLICATE' });
    expect(decideRefundObservation('FAILED', 'FAILED')).toEqual({ kind: 'DUPLICATE' });
  });

  it('maps an order closing to the refund reason', () => {
    expect(automaticReasonForClose('REJECTED', 'STORE_REJECTED')).toBe('ORDER_REJECTED');
    expect(automaticReasonForClose('EXPIRED', 'ACCEPTANCE_TIMEOUT')).toBe('ORDER_EXPIRED');
    expect(automaticReasonForClose('CANCELLED', 'CUSTOMER_REQUEST')).toBe('ORDER_CANCELLED');
    for (const staff of ['CUSTOMER_ASKED_SUPPORT', 'DUPLICATE_ORDER', 'SUSPECTED_FRAUD', 'OTHER']) {
      expect(automaticReasonForClose('CANCELLED', staff)).toBe('STAFF_CANCELLATION');
    }
    for (const other of ['UNAVAILABLE_NOTHING_REMAINS', 'AMENDMENT_DECLINED']) {
      expect(automaticReasonForClose('CANCELLED', other)).toBe('ORDER_CANCELLED');
    }
    expect(automaticReasonForClose('REJECTED', 'OTHER')).toBe('ORDER_REJECTED');
  });

  it('checks that a post-completion allocation balances', () => {
    const base = {
      merchantPayableReversalMinor: 98210n,
      commissionReversalMinor: 17331n,
      deliveryFeeReversalMinor: 0n,
      platformDiscountReversalMinor: 7075n,
      platformAbsorbedMinor: 0n,
    };
    expect(allocationBalances(108466n, base)).toBe(true);
    expect(allocationBalances(108467n, base)).toBe(false);
    expect(allocationBalances(10n, { ...base, merchantPayableReversalMinor: -1n })).toBe(false);
  });
});
