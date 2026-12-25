export type CashAnswerState = 'waiting' | 'reviewed' | 'all';
export type CashAnswerCode = 'CORRECT' | 'TIP' | 'NOT_TIP' | 'WRONG';

/** The API query for the list: "waiting" is reviewed=false, "all" sends no filter. */
export function cashAnswerQuery(input: {
  marketId: string;
  state: CashAnswerState;
  answer?: CashAnswerCode | undefined;
  cursor?: string | undefined;
}) {
  return {
    marketId: input.marketId,
    ...(input.state === 'all' ? {} : { reviewed: input.state === 'reviewed' }),
    ...(input.answer ? { answer: input.answer } : {}),
    ...(input.cursor ? { cursor: input.cursor } : {}),
  };
}

/** Whether to offer "mark reviewed": once, for a disagreeing answer, with the permission. */
export const canReview = (
  row: { needsReview: boolean; reviewedAt: unknown },
  mayRecord: boolean,
): boolean => mayRecord && row.needsReview && !row.reviewedAt;

/** The customer called the extra a tip: said where an overpayment refund is started. */
export const calledATip = (order: { cashCheck?: { answer?: unknown } | null }): boolean =>
  order.cashCheck?.answer === 'TIP';
