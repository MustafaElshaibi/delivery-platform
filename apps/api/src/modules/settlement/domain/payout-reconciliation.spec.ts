import {
  nextCheckDelaySeconds,
  notFoundConfirmationCount,
  notFoundRefusal,
  type RecordedCheck,
  shouldEscalate,
} from './payout-reconciliation.js';

const s = { firstDelaySeconds: 60, multiplierBps: 20_000, maxDelaySeconds: 3600 };
const at = (hours: number) => new Date(Date.UTC(2027, 0, 6) + hours * 3_600_000);
const nf = (hours: number): RecordedCheck => ({ result: 'NOT_FOUND', at: at(hours) });

describe('nextCheckDelaySeconds', () => {
  it('backs off by the multiplier and never exceeds the maximum', () => {
    expect(nextCheckDelaySeconds(1, s, 0.5)).toBe(60);
    expect(nextCheckDelaySeconds(2, s, 0.5)).toBe(120);
    expect(nextCheckDelaySeconds(3, s, 0.5)).toBe(240);
    expect(nextCheckDelaySeconds(40, s, 0.999)).toBe(3600);
    expect(nextCheckDelaySeconds(1, { ...s, firstDelaySeconds: 9000 }, 0.999)).toBe(3600);
  });
});

describe('shouldEscalate', () => {
  const policy = { escalateAfterChecks: 8, escalateAfterSeconds: 21_600 };
  it('escalates at either threshold and not before', () => {
    expect(shouldEscalate(7, 21_599, policy)).toBe(false);
    expect(shouldEscalate(8, 0, policy)).toBe(true);
    expect(shouldEscalate(0, 21_600, policy)).toBe(true);
  });
});

describe('notFoundConfirmationCount', () => {
  it('counts only checks an hour apart', () => {
    expect(notFoundConfirmationCount([nf(0), nf(0.5), nf(1)])).toBe(2);
    expect(notFoundConfirmationCount([nf(0), nf(1), nf(2)])).toBe(3);
  });

  it('is broken by any other result, including a failed read', () => {
    const broken: RecordedCheck[] = [nf(0), nf(1), { result: 'ERROR', at: at(1.5) }, nf(2)];
    expect(notFoundConfirmationCount(broken)).toBe(1);
    expect(notFoundConfirmationCount([nf(0), { result: 'CONFIRMED', at: at(1) }])).toBe(0);
  });
});

describe('notFoundRefusal', () => {
  const policy = { notFoundMinAgeSeconds: 172_800, notFoundConfirmations: 3 };
  const enough = [nf(0), nf(1), nf(2)];

  it('refuses a young payout, however many checks', () => {
    expect(notFoundRefusal({ ageSeconds: 172_799, checks: enough }, policy)).toBe(
      'PAYOUT_TOO_YOUNG',
    );
  });

  it('refuses too few spaced checks', () => {
    expect(
      notFoundRefusal({ ageSeconds: 200_000, checks: [nf(0), nf(0.2), nf(0.4)] }, policy),
    ).toBe('NOT_ENOUGH_NOT_FOUND_CHECKS');
  });

  it('allows a proposal once age and confirmations are met', () => {
    expect(notFoundRefusal({ ageSeconds: 172_800, checks: enough }, policy)).toBeNull();
  });
});
