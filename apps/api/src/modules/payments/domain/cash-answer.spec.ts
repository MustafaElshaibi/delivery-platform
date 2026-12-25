import { checkCashAnswer } from './cash-answer.js';

const check = (
  answer: Parameters<typeof checkCashAnswer>[0]['answer'],
  recordedMinor: bigint,
  customerAmountMinor: bigint | null = null,
) => checkCashAnswer({ answer, dueMinor: 1000n, recordedMinor, customerAmountMinor });

const code = (run: () => unknown) => {
  try {
    run();
  } catch (e) {
    return (e as { code: string }).code;
  }
  return null;
};

describe('the customer answer about recorded cash', () => {
  it('computes the tip as the whole difference, never from the client', () => {
    expect(check('TIP', 1500n)).toEqual({
      answer: 'TIP',
      customerAmountMinor: null,
      tipAmountMinor: 500n,
    });
    expect(check('NOT_TIP', 1500n).tipAmountMinor).toBeNull();
  });

  it('does not offer "correct" alone when more than due was recorded', () => {
    expect(code(() => check('CORRECT', 1001n))).toBe('CASH_ANSWER_EXTRA_UNNAMED');
    expect(check('CORRECT', 1000n).answer).toBe('CORRECT');
    expect(check('CORRECT', 900n).answer).toBe('CORRECT');
  });

  it('has no tip to name when nothing extra was recorded', () => {
    expect(code(() => check('TIP', 1000n))).toBe('CASH_ANSWER_NO_EXTRA');
    expect(code(() => check('NOT_TIP', 900n))).toBe('CASH_ANSWER_NO_EXTRA');
  });

  it('takes the own amount with WRONG only, different from the recorded one, 0 allowed', () => {
    expect(check('WRONG', 1000n, 0n).customerAmountMinor).toBe(0n);
    for (const amount of [null, -1n, 1000n, 10n ** 15n + 1n]) {
      expect(code(() => check('WRONG', 1000n, amount))).toBe('CASH_ANSWER_AMOUNT_INVALID');
    }
    expect(code(() => check('TIP', 1500n, 1500n))).toBe('CASH_ANSWER_AMOUNT_INVALID');
  });
});
