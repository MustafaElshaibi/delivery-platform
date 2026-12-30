import type { TransactionClient } from '../../../platform/database/prisma.service.js';
import type { ClaimOrderFacts } from '../../ordering/ordering.public.js';
import type { ClaimRefundState } from '../../payments/payments.public.js';
import {
  type ClaimKind,
  type ClaimParty,
  type ClaimResponse,
  type ClaimResult,
  type ClaimStatus,
  type CourierFinding,
  readyToPropose,
} from '../domain/claims.js';

export const CLAIM_INCLUDE = {
  lines: true,
  answers: true,
  replacement: true,
  proposals: { orderBy: { proposedAt: 'asc' as const } },
  courierReviews: { orderBy: { proposedAt: 'asc' as const } },
};

export type ClaimRow = NonNullable<Awaited<ReturnType<typeof loadClaim>>>;

export const loadClaim = (db: TransactionClient, id: string) =>
  db.itemClaim.findUnique({ where: { id }, include: CLAIM_INCLUDE });

export type ReplacementOutcome = 'DELIVERED' | 'NOT_DELIVERED' | 'WITHDRAWN';

export interface ReplacementView {
  note: string | null;
  offeredAt: Date;
  /** Null until the customer answered. */
  accepted: boolean | null;
  outcome: ReplacementOutcome | null;
}

export interface ClaimAnswerView {
  response: ClaimResponse;
  note: string | null;
  createdAt: Date;
}

export interface ClaimItemView {
  orderItemId: string;
  name: string;
  nameAr: string | null;
  variantName: string | null;
  quantity: number;
}

export interface PricedClaimItemView extends ClaimItemView {
  /** What the customer paid for these units, after discounts. */
  amountMinor: string;
}

interface ClaimBase {
  id: string;
  orderId: string;
  orderNumber: string;
  kind: ClaimKind;
  status: ClaimStatus;
  wholeOrder: boolean;
  createdAt: Date;
  answersDueAt: Date;
}

export interface CustomerClaimView extends ClaimBase {
  currency: string;
  note: string | null;
  items: PricedClaimItemView[];
  /** Null until decided. */
  result: ClaimResult | null;
  refundAmountMinor: string | null;
  refundState: ClaimRefundState | null;
  replacement: ReplacementView | null;
}

export interface StoreClaimView extends ClaimBase {
  storeId: string;
  currency: string;
  note: string | null;
  items: PricedClaimItemView[];
  deliveryFeeMinor: string;
  answer: ClaimAnswerView | null;
  replacement: ReplacementView | null;
  result: ClaimResult | null;
  /** What this decision takes from the store's balance; null until decided. */
  storeDebitMinor: string | null;
}

/** The courier sees the items and nothing about the customer, the photo or the money. */
export interface CourierClaimView extends ClaimBase {
  storeName: string;
  storeNameAr: string | null;
  items: ClaimItemView[];
  answer: ClaimAnswerView | null;
}

export interface ClaimProposalView {
  id: string;
  result: ClaimResult;
  amountMinor: string;
  merchantDebitMinor: string;
  commissionMinor: string;
  expenseMinor: string;
  note: string;
  status: 'PROPOSED' | 'APPROVED' | 'REJECTED' | 'WITHDRAWN';
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

export interface CourierReviewView {
  id: string;
  finding: CourierFinding;
  note: string;
  status: 'PROPOSED' | 'CONFIRMED' | 'REJECTED';
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  decisionNote: string | null;
}

export interface StaffClaimView extends ClaimBase {
  storeId: string;
  storeName: string;
  marketId: string;
  currency: string;
  customerId: string;
  courierId: string | null;
  ownCourier: boolean;
  note: string | null;
  items: PricedClaimItemView[];
  itemsMinor: string;
  deliveryFeeMinor: string;
  claimDeadline: Date;
  storeAnswer: ClaimAnswerView | null;
  courierAnswer: ClaimAnswerView | null;
  /** False while a proposal must still wait for an answer. */
  readyToPropose: boolean;
  replacement: ReplacementView | null;
  proposals: ClaimProposalView[];
  courierReviews: CourierReviewView[];
  refundId: string | null;
  refundState: ClaimRefundState | null;
}

const approved = (claim: ClaimRow) => claim.proposals.find((p) => p.status === 'APPROVED') ?? null;

function items(claim: ClaimRow, order: ClaimOrderFacts): PricedClaimItemView[] {
  const taken = new Map(claim.lines.map((l) => [l.orderItemId, l]));
  return order.lines.flatMap((line) => {
    const claimed = taken.get(line.orderItemId);
    return claimed
      ? [
          {
            orderItemId: line.orderItemId,
            name: line.name,
            nameAr: line.nameAr,
            variantName: line.variantName,
            quantity: claimed.quantity,
            amountMinor: claimed.amountMinor.toString(),
          },
        ]
      : [];
  });
}

const base = (claim: ClaimRow, order: ClaimOrderFacts): ClaimBase => ({
  id: claim.id,
  orderId: claim.orderId,
  orderNumber: order.orderNumber,
  kind: claim.kind as ClaimKind,
  status: claim.status as ClaimStatus,
  wholeOrder: claim.wholeOrder,
  createdAt: claim.createdAt,
  answersDueAt: claim.answersDueAt,
});

function replacement(claim: ClaimRow): ReplacementView | null {
  const r = claim.replacement;
  return r
    ? {
        note: r.note,
        offeredAt: r.offeredAt,
        accepted: r.accepted,
        outcome: r.outcome as ReplacementOutcome | null,
      }
    : null;
}

function answer(claim: ClaimRow, party: ClaimParty): ClaimAnswerView | null {
  const a = claim.answers.find((row) => row.party === party);
  return a ? { response: a.response as ClaimResponse, note: a.note, createdAt: a.createdAt } : null;
}

export function customerView(
  claim: ClaimRow,
  order: ClaimOrderFacts,
  refundState: ClaimRefundState | null,
): CustomerClaimView {
  const decision = approved(claim);
  return {
    ...base(claim, order),
    currency: claim.currency,
    note: claim.note,
    items: items(claim, order),
    result: (decision?.result as ClaimResult | undefined) ?? null,
    refundAmountMinor: decision ? decision.amountMinor.toString() : null,
    refundState,
    replacement: replacement(claim),
  };
}

export function storeView(claim: ClaimRow, order: ClaimOrderFacts): StoreClaimView {
  const decision = approved(claim);
  return {
    ...base(claim, order),
    storeId: claim.storeId,
    currency: claim.currency,
    note: claim.note,
    items: items(claim, order),
    deliveryFeeMinor: claim.deliveryFeeMinor.toString(),
    answer: answer(claim, 'STORE'),
    replacement: replacement(claim),
    result: (decision?.result as ClaimResult | undefined) ?? null,
    storeDebitMinor: decision ? decision.merchantDebitMinor.toString() : null,
  };
}

export function courierView(claim: ClaimRow, order: ClaimOrderFacts): CourierClaimView {
  return {
    ...base(claim, order),
    storeName: order.storeName,
    storeNameAr: order.storeNameAr,
    items: items(claim, order).map(({ amountMinor: _, ...item }) => item),
    answer: answer(claim, 'COURIER'),
  };
}

/** Both answered; a claim without a courier needs the store only. */
const everyoneAnswered = (claim: ClaimRow): boolean =>
  answer(claim, 'STORE') !== null &&
  (claim.courierId === null || answer(claim, 'COURIER') !== null);

/** Both answered, or the time to answer is over: a silent party never blocks the decision. */
export const answersSettled = (claim: ClaimRow, now: Date): boolean =>
  now >= claim.answersDueAt || everyoneAnswered(claim);

export function staffView(
  claim: ClaimRow,
  order: ClaimOrderFacts,
  refundState: ClaimRefundState | null,
  now: Date,
): StaffClaimView {
  return {
    ...base(claim, order),
    storeId: claim.storeId,
    storeName: order.storeName,
    marketId: claim.marketId,
    currency: claim.currency,
    customerId: claim.customerId,
    courierId: claim.courierId,
    ownCourier: claim.ownCourier,
    note: claim.note,
    items: items(claim, order),
    itemsMinor: claim.lines.reduce((n, l) => n + l.amountMinor, 0n).toString(),
    deliveryFeeMinor: claim.deliveryFeeMinor.toString(),
    claimDeadline: claim.claimDeadline,
    storeAnswer: answer(claim, 'STORE'),
    courierAnswer: answer(claim, 'COURIER'),
    readyToPropose: readyToPropose({
      status: claim.status as ClaimStatus,
      answersDueAt: claim.answersDueAt,
      now,
      answered: everyoneAnswered(claim),
    }),
    replacement: replacement(claim),
    proposals: claim.proposals.map((p) => ({
      id: p.id,
      result: p.result as ClaimResult,
      amountMinor: p.amountMinor.toString(),
      merchantDebitMinor: p.merchantDebitMinor.toString(),
      commissionMinor: p.commissionMinor.toString(),
      expenseMinor: p.expenseMinor.toString(),
      note: p.note,
      status: p.status as ClaimProposalView['status'],
      proposedBy: p.proposedBy,
      proposedAt: p.proposedAt,
      decidedBy: p.decidedBy,
      decidedAt: p.decidedAt,
      decisionNote: p.decisionNote,
    })),
    courierReviews: claim.courierReviews.map((r) => ({
      id: r.id,
      finding: r.finding as CourierFinding,
      note: r.note,
      status: r.status as CourierReviewView['status'],
      proposedBy: r.proposedBy,
      proposedAt: r.proposedAt,
      decidedBy: r.decidedBy,
      decidedAt: r.decidedAt,
      decisionNote: r.decisionNote,
    })),
    refundId: claim.refundId,
    refundState,
  };
}
