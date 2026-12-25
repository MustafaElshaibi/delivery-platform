/** Customers' cash answers and couriers' declared change (T-PAY-CASH-005). */
export const cashAnswersEn = {
  title: "Customers' cash answers",
  intro:
    'What customers said about the cash their courier recorded. "Paid another amount" and "not a tip" are for Finance to look at. Marking one reviewed moves no money.',
  filterState: 'Show',
  waiting: 'Waiting for review',
  reviewed: 'Reviewed',
  everything: 'All answers',
  filterAnswer: 'Answer',
  anyAnswer: 'Any answer',
  none: 'No cash answers to show.',
  answer: {
    CORRECT: 'The amount is correct',
    TIP: 'The extra was a tip',
    NOT_TIP: 'The extra was not a tip',
    WRONG: 'Paid another amount',
  } as Record<string, string>,
  order: 'Order',
  courier: 'Courier',
  due: 'Total due',
  recorded: 'Courier recorded',
  says: 'Customer says they paid',
  tip: 'Tip',
  custodyLabel: 'Whose cash',
  note: 'What was checked',
  markReviewed: 'Mark reviewed',
  reviewedBy: (name: string, note: string) => `Reviewed by ${name}: “${note}”`,
  more: 'Show more',
  tipSaid: 'The customer said the extra was a tip for the courier. Check before refunding it.',
  ownChange: {
    title: "Courier's own money, declared",
    hint: 'Change the courier says they carry today. It is not platform cash: not held, not counted in the limit, not in the books.',
    declared: (amount: string, at: string) => `${amount}, declared ${at}`,
    nothing: 'Nothing declared today.',
  },
};
export const cashAnswerErrorsEn = {
  CASH_ANSWER_ALREADY_REVIEWED: 'Someone already reviewed this answer.',
  CASH_ANSWER_NEEDS_NO_REVIEW: 'This answer agrees with what was recorded.',
  CASH_ANSWER_NOT_FOUND: 'This answer does not exist.',
};
