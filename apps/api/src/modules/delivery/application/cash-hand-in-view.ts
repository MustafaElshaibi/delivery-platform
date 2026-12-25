import type {
  CoveredOrder,
  HandInAnswerKind,
  HandInRecord,
} from '../../payments/payments.public.js';

/** A hand-in as the API shows it: amounts as strings of minor units. */
export interface CoveredOrderView {
  paymentId: string;
  orderId: string;
  amountMinor: string;
  collectedMinor: string;
  deliveredAt: Date;
}

export interface HandInView {
  id: string;
  receiptNumber: string;
  amountMinor: string;
  currency: string;
  currencyExponent: number;
  createdAt: Date;
  /** Display name only. */
  receivedByName: string;
  answerRequested: boolean;
  orders: CoveredOrderView[];
  answer: {
    answer: HandInAnswerKind;
    claimedMinor: string | null;
    note: string | null;
    answeredAt: Date;
  } | null;
  /** When a second person reviewed a dispute. */
  reviewedAt: Date | null;
}

export const coveredView = (o: CoveredOrder): CoveredOrderView => ({
  paymentId: o.paymentId,
  orderId: o.orderId,
  amountMinor: o.amountMinor.toString(),
  collectedMinor: o.collectedMinor.toString(),
  deliveredAt: o.deliveredAt,
});

export const handInView = (
  r: HandInRecord,
  currencyExponent: number,
  receivedByName: string,
): HandInView => ({
  id: r.id,
  receiptNumber: r.receiptNumber,
  amountMinor: r.amountMinor.toString(),
  currency: r.currency,
  currencyExponent,
  createdAt: r.createdAt,
  receivedByName,
  answerRequested: r.answerRequested,
  orders: r.orders.map(coveredView),
  answer: r.answer
    ? { ...r.answer, claimedMinor: r.answer.claimedMinor?.toString() ?? null }
    : null,
  reviewedAt: r.review?.reviewedAt ?? null,
});
