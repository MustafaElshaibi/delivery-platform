import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * T-PAY-CASH-005 (D-074g): what a customer may say about the cash the courier recorded. Only the
 * customer can call an extra amount a tip; no answer means an overpayment, and nothing converts it.
 * No ledger effect: the books use what the courier recorded, and how a tip is released from
 * overpayment suspense waits for the accountant.
 */
export const CASH_ANSWERS = ['CORRECT', 'TIP', 'NOT_TIP', 'WRONG'] as const;
export type CashAnswerKind = (typeof CASH_ANSWERS)[number];

/** The answers Finance looks at. */
export const REVIEWABLE_ANSWERS = ['WRONG', 'NOT_TIP'] as const;

export const needsReview = (answer: CashAnswerKind): boolean =>
  answer === 'WRONG' || answer === 'NOT_TIP';

/** The system money maximum, as for a courier's collected amount. */
const MAX_MINOR = 10n ** 15n;

export interface CheckedAnswer {
  answer: CashAnswerKind;
  customerAmountMinor: bigint | null;
  tipAmountMinor: bigint | null;
}

const refuse = (code: string, message: string, field: string, issue: string) =>
  new DomainError('RULE_VIOLATION', code, message, [{ field, issue }]);

export function checkCashAnswer(input: {
  answer: CashAnswerKind;
  dueMinor: bigint;
  recordedMinor: bigint;
  customerAmountMinor: bigint | null;
}): CheckedAnswer {
  const { answer, dueMinor, recordedMinor, customerAmountMinor } = input;
  const extra = recordedMinor - dueMinor;
  if (answer === 'CORRECT' && extra > 0n) {
    throw refuse(
      'CASH_ANSWER_EXTRA_UNNAMED',
      'You paid more than the total. Say whether the extra was a tip.',
      'answer',
      'use TIP, NOT_TIP or WRONG',
    );
  }
  if ((answer === 'TIP' || answer === 'NOT_TIP') && extra <= 0n) {
    throw refuse(
      'CASH_ANSWER_NO_EXTRA',
      'Nothing more than the total was recorded.',
      'answer',
      'use CORRECT or WRONG',
    );
  }
  if (answer === 'WRONG') {
    if (customerAmountMinor === null || customerAmountMinor < 0n) {
      throw refuse(
        'CASH_ANSWER_AMOUNT_INVALID',
        'Enter the amount you paid.',
        'customerAmountMinor',
        'required with WRONG',
      );
    }
    if (customerAmountMinor > MAX_MINOR || customerAmountMinor === recordedMinor) {
      throw refuse(
        'CASH_ANSWER_AMOUNT_INVALID',
        'Enter the amount you paid. It must differ from the recorded amount.',
        'customerAmountMinor',
        'different from the recorded amount',
      );
    }
  } else if (customerAmountMinor !== null) {
    throw refuse(
      'CASH_ANSWER_AMOUNT_INVALID',
      'An amount is only sent when the recorded amount is wrong.',
      'customerAmountMinor',
      'only with WRONG',
    );
  }
  return {
    answer,
    customerAmountMinor: answer === 'WRONG' ? customerAmountMinor : null,
    tipAmountMinor: answer === 'TIP' ? extra : null,
  };
}
