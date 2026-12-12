import {
  nextCheckDelaySeconds,
  notFoundConfirmationCount,
  notFoundRefusal,
  sanitizeCode,
  shouldEscalate,
  type CheckResult,
} from './reconciliation.js';

const settings = {
  firstDelaySeconds: 60,
  multiplierBps: 20_000,
  maxDelaySeconds: 3600,
  escalateAfterChecks: 8,
  escalateAfterSeconds: 21_600,
  providerNotFoundMinAgeSeconds: 172_800,
  notFoundConfirmations: 3,
};

/** 0.5 is the middle of the jitter band: no change. */
const delays = (n: number) =>
  Array.from({ length: n }, (_, i) => nextCheckDelaySeconds(i + 1, settings, 0.5));

describe('reconciliation backoff', () => {
  it('doubles from the first delay and stops at the maximum', () => {
    expect(delays(8)).toEqual([60, 120, 240, 480, 960, 1920, 3600, 3600]);
  });

  it('jitters by at most ten percent and never goes above the maximum', () => {
    expect(nextCheckDelaySeconds(2, settings, 0)).toBe(108);
    expect(nextCheckDelaySeconds(2, settings, 0.999999)).toBe(132);
    expect(nextCheckDelaySeconds(50, settings, 0.999999)).toBe(3600);
    expect(nextCheckDelaySeconds(100_000, settings, 0.5)).toBe(3600);
  });
});

describe('escalation', () => {
  it('fires at either threshold', () => {
    expect(shouldEscalate(7, 100, settings)).toBe(false);
    expect(shouldEscalate(8, 100, settings)).toBe(true);
    expect(shouldEscalate(1, 21_600, settings)).toBe(true);
  });
});

describe('not-found eligibility', () => {
  const at = (hoursAgo: number, result: CheckResult = 'NOT_FOUND') => ({
    result,
    at: new Date(Date.UTC(2026, 0, 2) - hoursAgo * 3_600_000),
  });
  const old = 200_000;

  it('counts only answers at least an hour apart, newest first', () => {
    expect(notFoundConfirmationCount([at(3), at(2), at(1)])).toBe(3);
    expect(notFoundConfirmationCount([at(3), at(2.9), at(2.8)])).toBe(1);
    expect(notFoundConfirmationCount([at(3), at(2), at(1.5), at(1)])).toBe(3);
  });

  it('any other answer ends the run', () => {
    expect(notFoundConfirmationCount([at(4), at(3), at(2, 'ERROR'), at(1)])).toBe(1);
    expect(notFoundConfirmationCount([at(3), at(2), at(1, 'PENDING')])).toBe(0);
  });

  it('refuses an unescalated, young or thinly checked case', () => {
    const checks = [at(3), at(2), at(1)];
    expect(notFoundRefusal({ escalated: false, ageSeconds: old, checks }, settings)).toBe(
      'CASE_NOT_ESCALATED',
    );
    expect(notFoundRefusal({ escalated: true, ageSeconds: 100, checks }, settings)).toBe(
      'CASE_TOO_YOUNG',
    );
    expect(
      notFoundRefusal({ escalated: true, ageSeconds: old, checks: checks.slice(1) }, settings),
    ).toBe('CASE_NOT_ENOUGH_NOT_FOUND_CHECKS');
    expect(notFoundRefusal({ escalated: true, ageSeconds: old, checks }, settings)).toBeNull();
  });
});

describe('evidence codes', () => {
  it('keeps short codes and drops anything that could carry a URL or text', () => {
    expect(sanitizeCode('STRIPE_SESSION_STATE_UNEXPECTED')).toBe('STRIPE_SESSION_STATE_UNEXPECTED');
    expect(sanitizeCode('https://pay.example/x?secret=1')).toBe('UNREADABLE');
    expect(sanitizeCode('a'.repeat(65))).toBe('UNREADABLE');
  });
});
