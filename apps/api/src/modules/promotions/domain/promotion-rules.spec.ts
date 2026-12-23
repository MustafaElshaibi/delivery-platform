import {
  assertCodeApproval,
  assertCodeRaise,
  assertMove,
  assertOfferWithinLimits,
  termsOf,
} from './promotion-rules.js';

const money = (amountMinor: string) => ({ amountMinor, currency: 'YER' });
const day = 86_400_000;
const now = new Date('2026-12-23T00:00:00Z');
const later = (days: number) => new Date(now.getTime() + days * day);

describe('promotion rules (ADR-0048)', () => {
  const offer = (rateBps: number, days = 7) => ({
    terms: termsOf(
      { discountType: 'PERCENTAGE', rateBps, startsAt: now, endsAt: later(days) },
      now,
    ),
    startsAt: now,
    endsAt: later(days),
    currency: 'YER',
  });

  it('refuses inconsistent terms', () => {
    const base = { startsAt: now, endsAt: later(1) };
    expect(() => termsOf({ ...base, discountType: 'PERCENTAGE' }, now)).toThrow();
    expect(() => termsOf({ ...base, discountType: 'FIXED', amountMinor: '0' }, now)).toThrow();
    expect(() =>
      termsOf({ ...base, discountType: 'FIXED', amountMinor: '5', rateBps: 100 }, now),
    ).toThrow();
    expect(() =>
      termsOf({ discountType: 'FIXED', amountMinor: '5', startsAt: now, endsAt: now }, now),
    ).toThrow();
  });

  it('keeps store offers within the limits, and fails closed without them', () => {
    const limits = { maxOfferRateBps: 2000, maxOfferDays: 30 };
    expect(() => assertOfferWithinLimits(null, offer(100))).toThrow('not set up');
    expect(() => assertOfferWithinLimits(limits, offer(2000, 30))).not.toThrow();
    expect(() => assertOfferWithinLimits(limits, offer(2001))).toThrow('above');
    expect(() => assertOfferWithinLimits(limits, offer(100, 31))).toThrow('above');
    const fixedOffer = {
      ...offer(100),
      terms: termsOf(
        { discountType: 'FIXED', amountMinor: '500', startsAt: now, endsAt: later(1) },
        now,
      ),
    };
    expect(() => assertOfferWithinLimits(limits, fixedOffer)).toThrow('not set up');
    expect(() =>
      assertOfferWithinLimits({ ...limits, maxOfferAmount: money('500') }, fixedOffer),
    ).not.toThrow();
    expect(() =>
      assertOfferWithinLimits({ ...limits, maxOfferAmount: money('499') }, fixedOffer),
    ).toThrow('above');
  });

  it('asks for a second person above the own-approval budget', () => {
    const limits = { maxCodeBudget: money('1000'), ownApprovalMaxBudget: money('100') };
    const approve = (budgetMinor: bigint, approvedBy = 'a') =>
      assertCodeApproval(limits, { budgetMinor, currency: 'YER', createdBy: 'a', approvedBy });
    expect(() => approve(100n)).not.toThrow();
    expect(() => approve(101n)).toThrow('Another person');
    expect(() => approve(101n, 'b')).not.toThrow();
    expect(() => approve(1001n, 'b')).toThrow('above');
    expect(() =>
      assertCodeApproval(null, {
        budgetMinor: 1n,
        currency: 'YER',
        createdBy: 'a',
        approvedBy: 'b',
      }),
    ).toThrow('not set up');
  });

  it('raises a budget only up to the own-approval amount', () => {
    const limits = { maxCodeBudget: money('1000'), ownApprovalMaxBudget: money('100') };
    const raise = (budgetMinor: bigint) =>
      assertCodeRaise(limits, { budgetMinor, currency: 'YER' });
    expect(() => raise(100n)).not.toThrow();
    expect(() => raise(101n)).toThrow('new code');
    expect(() => assertCodeRaise(null, { budgetMinor: 1n, currency: 'YER' })).toThrow('not set up');
  });

  it('moves only along the lifecycle', () => {
    expect(() => assertMove('DRAFT', 'activate')).not.toThrow();
    expect(() => assertMove('ENDED', 'end')).toThrow();
    expect(() => assertMove('ACTIVE', 'activate')).toThrow();
    expect(() => assertMove('PAUSED', 'resume')).not.toThrow();
  });
});
