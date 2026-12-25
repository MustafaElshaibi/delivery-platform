import { describe, expect, it } from 'vitest';
import { describeError } from '../../src/i18n/i18n';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { calledATip, canReview, cashAnswerQuery } from '../../src/lib/cash-answers';

describe("customers' cash answers (T-PAY-CASH-005)", () => {
  it('asks the API for those waiting, reviewed or all', () => {
    expect(cashAnswerQuery({ marketId: 'm', state: 'waiting' })).toEqual({
      marketId: 'm',
      reviewed: false,
    });
    expect(cashAnswerQuery({ marketId: 'm', state: 'reviewed', answer: 'WRONG' })).toEqual({
      marketId: 'm',
      reviewed: true,
      answer: 'WRONG',
    });
    expect(cashAnswerQuery({ marketId: 'm', state: 'all', cursor: 'c' })).toEqual({
      marketId: 'm',
      cursor: 'c',
    });
  });

  it('offers a review once, for a disagreeing answer, to those who record cash', () => {
    const waiting = { needsReview: true, reviewedAt: null };
    expect(canReview(waiting, true)).toBe(true);
    expect(canReview(waiting, false)).toBe(false);
    expect(canReview({ ...waiting, reviewedAt: '2026-12-24T10:00:00Z' }, true)).toBe(false);
    expect(canReview({ needsReview: false, reviewedAt: null }, true)).toBe(false);
  });

  it('warns where a refund is started only when the customer called the extra a tip', () => {
    expect(calledATip({ cashCheck: { answer: 'TIP' } })).toBe(true);
    for (const cashCheck of [null, { answer: null }, { answer: 'NOT_TIP' }]) {
      expect(calledATip({ cashCheck })).toBe(false);
    }
  });

  it('names every answer and refusal in both languages', () => {
    for (const t of [en, ar]) {
      for (const code of ['CORRECT', 'TIP', 'NOT_TIP', 'WRONG']) {
        expect(t.cashAnswers.answer[code]).toBeTruthy();
      }
    }
    expect(describeError(ar, 'ar', { code: 'CASH_ANSWER_ALREADY_REVIEWED', message: 'x' })).toBe(
      ar.errors.CASH_ANSWER_ALREADY_REVIEWED,
    );
  });
});
