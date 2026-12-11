import {
  type AttemptStatus,
  attemptRank,
  decideCapture,
  decideObservation,
  obligationAfterAttempt,
  paymentWindowState,
} from './online-payment.js';

describe('online payment domain (ADR-0036 §2, §4.2)', () => {
  it('ranks CREATED/UNKNOWN < REQUIRES_ACTION < PENDING < AUTHORIZED < terminal', () => {
    const rank = (s: AttemptStatus) => attemptRank(s);
    expect([rank('CREATED'), rank('UNKNOWN')]).toEqual([0, 0]);
    expect(rank('REQUIRES_ACTION')).toBe(1);
    expect(rank('PENDING')).toBe(2);
    expect(rank('AUTHORIZED')).toBe(3);
    for (const t of ['CAPTURED', 'FAILED', 'EXPIRED', 'VOIDED'] as const) expect(rank(t)).toBe(4);
  });

  describe('out-of-order observations', () => {
    it('applies forward moves and ignores stale ones', () => {
      expect(decideObservation('CREATED', 'REQUIRES_ACTION')).toEqual({
        kind: 'APPLY',
        steps: ['REQUIRES_ACTION'],
      });
      expect(decideObservation('REQUIRES_ACTION', 'PENDING')).toEqual({
        kind: 'APPLY',
        steps: ['PENDING'],
      });
      expect(decideObservation('PENDING', 'REQUIRES_ACTION')).toEqual({ kind: 'STALE' });
      expect(decideObservation('PENDING', 'PENDING')).toEqual({ kind: 'STALE' });
      expect(decideObservation('REQUIRES_ACTION', 'REQUIRES_ACTION')).toEqual({ kind: 'STALE' });
    });

    it('goes through UNKNOWN when a capture or processing arrives before the session is stored', () => {
      expect(decideObservation('CREATED', 'CAPTURED')).toEqual({
        kind: 'APPLY',
        steps: ['UNKNOWN', 'CAPTURED'],
      });
      expect(decideObservation('CREATED', 'PENDING')).toEqual({
        kind: 'APPLY',
        steps: ['UNKNOWN', 'PENDING'],
      });
      expect(decideObservation('CREATED', 'EXPIRED')).toEqual({ kind: 'STALE' });
    });

    it('a second terminal observation that disagrees is not applied', () => {
      expect(decideObservation('EXPIRED', 'EXPIRED')).toEqual({ kind: 'DUPLICATE' });
      expect(decideObservation('EXPIRED', 'FAILED')).toEqual({ kind: 'CONFLICT' });
      expect(decideObservation('FAILED', 'EXPIRED')).toEqual({ kind: 'CONFLICT' });
      expect(decideObservation('CAPTURED', 'EXPIRED')).toEqual({ kind: 'CONFLICT' });
      expect(decideObservation('CAPTURED', 'PENDING')).toEqual({ kind: 'STALE' });
      expect(decideObservation('EXPIRED', 'REQUIRES_ACTION')).toEqual({ kind: 'STALE' });
    });

    it('a capture is the one observation that overrides an ended attempt (A12)', () => {
      for (const ended of ['EXPIRED', 'FAILED', 'VOIDED'] as const) {
        expect(decideObservation(ended, 'CAPTURED')).toEqual({ kind: 'LATE_CAPTURE' });
      }
      expect(decideObservation('CAPTURED', 'CAPTURED')).toEqual({ kind: 'SECOND_CAPTURE' });
    });

    it('a decline inside Checkout does not fail a REQUIRES_ACTION attempt', () => {
      expect(decideObservation('REQUIRES_ACTION', 'FAILED')).toEqual({ kind: 'STALE' });
      expect(decideObservation('PENDING', 'FAILED')).toEqual({ kind: 'APPLY', steps: ['FAILED'] });
      expect(decideObservation('UNKNOWN', 'FAILED')).toEqual({ kind: 'APPLY', steps: ['FAILED'] });
    });

    it('every capturing path from a live state ends at CAPTURED', () => {
      for (const s of ['REQUIRES_ACTION', 'PENDING', 'UNKNOWN', 'AUTHORIZED'] as const) {
        expect(decideObservation(s, 'CAPTURED')).toEqual({ kind: 'APPLY', steps: ['CAPTURED'] });
      }
    });
  });

  describe('the obligation mirrors its attempt', () => {
    it('follows O2–O4 and returns to PENDING after a confirmed end (O3)', () => {
      expect(obligationAfterAttempt('REQUIRES_ACTION', 'PENDING')).toBe('REQUIRES_ACTION');
      expect(obligationAfterAttempt('PENDING', 'REQUIRES_ACTION')).toBe('PENDING');
      expect(obligationAfterAttempt('UNKNOWN', 'REQUIRES_ACTION')).toBe('UNKNOWN');
      expect(obligationAfterAttempt('EXPIRED', 'REQUIRES_ACTION')).toBe('PENDING');
      expect(obligationAfterAttempt('FAILED', 'UNKNOWN')).toBe('PENDING');
      expect(obligationAfterAttempt('REQUIRES_ACTION', 'REQUIRES_ACTION')).toBeNull();
    });

    it('never moves a closed or captured obligation', () => {
      for (const o of ['CAPTURED', 'EXPIRED', 'VOIDED', 'FAILED'] as const) {
        expect(obligationAfterAttempt('REQUIRES_ACTION', o)).toBeNull();
      }
    });
  });

  describe('decideCapture matrix (§4.2)', () => {
    const ok = {
      identityOk: true,
      amountMinor: 1000n,
      attemptAmountMinor: 1000n,
      primaryExists: false,
      attemptEnded: false,
      obligation: 'REQUIRES_ACTION' as const,
      orderStatus: 'AWAITING_PAYMENT',
    };

    it('is PRIMARY only when every guard holds', () => {
      expect(decideCapture(ok)).toEqual({ role: 'PRIMARY' });
      for (const obligation of ['PENDING', 'REQUIRES_ACTION', 'UNKNOWN', 'AUTHORIZED'] as const) {
        expect(decideCapture({ ...ok, obligation })).toEqual({ role: 'PRIMARY' });
      }
    });

    it('records everything else UNAPPLIED, with the right case', () => {
      expect(decideCapture({ ...ok, identityOk: false })).toMatchObject({
        role: 'UNAPPLIED',
        caseKind: 'AMOUNT_MISMATCH',
      });
      expect(decideCapture({ ...ok, amountMinor: 999n })).toMatchObject({
        role: 'UNAPPLIED',
        caseKind: 'AMOUNT_MISMATCH',
      });
      expect(decideCapture({ ...ok, amountMinor: 1001n })).toMatchObject({
        caseKind: 'AMOUNT_MISMATCH',
      });
      expect(decideCapture({ ...ok, primaryExists: true })).toMatchObject({
        caseKind: 'STATE_CONFLICT',
      });
      expect(decideCapture({ ...ok, attemptEnded: true })).toMatchObject({
        caseKind: 'UNAPPLIED_CAPTURE',
      });
      for (const obligation of ['EXPIRED', 'VOIDED', 'FAILED', 'CAPTURED'] as const) {
        expect(decideCapture({ ...ok, obligation })).toMatchObject({
          role: 'UNAPPLIED',
          caseKind: obligation === 'CAPTURED' ? 'UNAPPLIED_CAPTURE' : 'UNAPPLIED_CAPTURE',
        });
      }
      for (const orderStatus of ['CANCELLED', 'PLACED', 'EXPIRED']) {
        expect(decideCapture({ ...ok, orderStatus })).toMatchObject({
          role: 'UNAPPLIED',
          caseKind: 'UNAPPLIED_CAPTURE',
        });
      }
    });
  });

  it('classifies the payment window by the clock', () => {
    const deadline = new Date('2026-12-11T10:00:00Z');
    expect(paymentWindowState(new Date('2026-12-11T09:59:59Z'), deadline, 300)).toBe('OPEN');
    expect(paymentWindowState(deadline, deadline, 300)).toBe('GRACE');
    expect(paymentWindowState(new Date('2026-12-11T10:04:59Z'), deadline, 300)).toBe('GRACE');
    expect(paymentWindowState(new Date('2026-12-11T10:05:00Z'), deadline, 300)).toBe('CLOSED');
    expect(paymentWindowState(deadline, deadline, 0)).toBe('CLOSED');
  });
});
