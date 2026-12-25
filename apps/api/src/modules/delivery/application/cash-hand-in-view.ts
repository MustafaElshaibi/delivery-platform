import type {
  CoveredOrder,
  HandInAnswerKind,
  HandInRecord,
} from '../../payments/payments.public.js';

/** A hand-in as the API shows it: amounts as strings of minor units. */
export interface CoveredOrderView {
  paymentId: string;
  orderId: string;
  orderNumber: string;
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

/** [numbers]: order id to order number, from the ordering module. */
export const coveredView = (o: CoveredOrder, numbers: Map<string, string>): CoveredOrderView => ({
  paymentId: o.paymentId,
  orderId: o.orderId,
  orderNumber: numbers.get(o.orderId) ?? '',
  amountMinor: o.amountMinor.toString(),
  collectedMinor: o.collectedMinor.toString(),
  deliveredAt: o.deliveredAt,
});

export const handInView = (
  r: HandInRecord,
  currencyExponent: number,
  receivedByName: string,
  numbers: Map<string, string>,
): HandInView => ({
  id: r.id,
  receiptNumber: r.receiptNumber,
  amountMinor: r.amountMinor.toString(),
  currency: r.currency,
  currencyExponent,
  createdAt: r.createdAt,
  receivedByName,
  answerRequested: r.answerRequested,
  orders: r.orders.map((o) => coveredView(o, numbers)),
  answer: r.answer
    ? { ...r.answer, claimedMinor: r.answer.claimedMinor?.toString() ?? null }
    : null,
  reviewedAt: r.review?.reviewedAt ?? null,
});
