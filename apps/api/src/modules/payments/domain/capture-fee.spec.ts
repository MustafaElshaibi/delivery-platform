import {
  captureIdentityMatches,
  decideLateFee,
  FEE_FOLLOWUP_MAX_AGE_SECONDS,
  FEE_FOLLOWUP_MAX_READS,
  feeFollowUpExhausted,
} from './capture-fee.js';

const ours = {
  attemptId: 'a',
  paymentId: 'p',
  orderId: 'o',
  marketId: 'm',
  providerMode: 'SANDBOX',
  providerAccountRef: null,
  currency: 'USD',
};
const report = {
  metadata: { attemptId: 'a', paymentId: 'p', orderId: 'o', marketId: 'm' },
  livemode: false,
  account: null,
  currency: 'usd',
};

describe('late provider fee rules', () => {
  it('matches only a report that agrees on every identity fact', () => {
    expect(captureIdentityMatches(ours, report)).toBe(true);
    for (const wrong of [
      { metadata: { ...report.metadata, attemptId: 'x' } },
      { metadata: { ...report.metadata, paymentId: 'x' } },
      { metadata: { ...report.metadata, orderId: 'x' } },
      { metadata: { ...report.metadata, marketId: 'x' } },
      { metadata: {} },
      { livemode: true },
      { currency: 'EUR' },
    ]) {
      expect(captureIdentityMatches(ours, { ...report, ...wrong })).toBe(false);
    }
    const account = { ...ours, providerAccountRef: 'acct_1' };
    expect(captureIdentityMatches(account, report)).toBe(false);
    expect(captureIdentityMatches(account, { ...report, account: 'acct_1' })).toBe(true);
  });

  it('records once, never overwrites, and never converts a currency', () => {
    const none = { feeMinor: null, feeCurrency: null };
    const recorded = { feeMinor: 100n, feeCurrency: 'USD' };
    const usd = (amountMinor: bigint) => ({ amountMinor, currency: 'usd' });
    expect(decideLateFee(none, usd(100n), 'USD')).toBe('RECORD');
    expect(decideLateFee(none, usd(0n), 'USD')).toBe('RECORD');
    expect(decideLateFee(recorded, usd(100n), 'USD')).toBe('SAME');
    expect(decideLateFee(recorded, usd(101n), 'USD')).toBe('DIFFERENT');
    expect(decideLateFee(recorded, { amountMinor: 100n, currency: 'EUR' }, 'USD')).toBe(
      'DIFFERENT',
    );
    expect(decideLateFee(none, { amountMinor: 100n, currency: 'EUR' }, 'USD')).toBe(
      'FOREIGN_CURRENCY',
    );
    expect(decideLateFee(none, usd(-1n), 'USD')).toBe('UNUSABLE');
  });

  it('stops reading at either bound', () => {
    expect(feeFollowUpExhausted(FEE_FOLLOWUP_MAX_READS - 1, 0)).toBe(false);
    expect(feeFollowUpExhausted(FEE_FOLLOWUP_MAX_READS, 0)).toBe(true);
    expect(feeFollowUpExhausted(1, FEE_FOLLOWUP_MAX_AGE_SECONDS - 1)).toBe(false);
    expect(feeFollowUpExhausted(1, FEE_FOLLOWUP_MAX_AGE_SECONDS)).toBe(true);
  });
});
