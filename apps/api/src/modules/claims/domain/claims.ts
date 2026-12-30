/**
 * Claims for a wrong or missing item on a delivered cash order (T-PAYMENT-009; D-074i, D-074j,
 * D-074n, D-173). Pure: no NestJS, Prisma or SDK. The server computes every amount from the
 * order's stored money; nothing here is chosen by a client.
 */
import { splitByLargestRemainder } from '../../promotions/discount.public.js';

export const CLAIM_KINDS = ['WRONG', 'MISSING'] as const;
export type ClaimKind = (typeof CLAIM_KINDS)[number];

export const CLAIM_STATUSES = [
  'OPEN',
  'REPLACEMENT_OFFERED',
  'REPLACEMENT_ACCEPTED',
  'PROPOSED',
  'DECIDED',
  'REPLACED',
] as const;
export type ClaimStatus = (typeof CLAIM_STATUSES)[number];

export const CLAIM_RESULTS = [
  'STORE_AT_FAULT',
  'PLATFORM_AT_FAULT',
  'NOT_PROVED',
  'CAUSE_UNKNOWN',
] as const;
export type ClaimResult = (typeof CLAIM_RESULTS)[number];

export const CLAIM_PARTIES = ['STORE', 'COURIER'] as const;
export type ClaimParty = (typeof CLAIM_PARTIES)[number];
export const CLAIM_RESPONSES = ['AGREE', 'DISAGREE', 'UNSURE'] as const;
export type ClaimResponse = (typeof CLAIM_RESPONSES)[number];

export const COURIER_FINDINGS = ['AT_FAULT', 'NOT_AT_FAULT'] as const;
export type CourierFinding = (typeof COURIER_FINDINGS)[number];

export interface OrderLine {
  orderItemId: string;
  /** Effective quantity: the latest revision's, else the order's (0 = removed). */
  quantity: number;
  lineTotalMinor: bigint;
  discountShareMinor: bigint;
}

export interface LineAmount {
  orderItemId: string;
  quantity: number;
  /** What the customer paid for these units, after discounts. */
  amountMinor: bigint;
  /** The part of the order's commission that belongs to these units. */
  commissionMinor: bigint;
}

/**
 * The units `[from, from + take)` of a whole: rounding down the running total means that the
 * parts of any split of a line add up to exactly the line, never more.
 */
export const share = (total: bigint, from: number, take: number, of: number): bigint =>
  (total * BigInt(from + take)) / BigInt(of) - (total * BigInt(from)) / BigInt(of);

export function claimLineAmounts(input: {
  lines: readonly OrderLine[];
  commissionMinor: bigint;
  /** Whether the store's own discount lowered the commission base (ADR-0048). */
  merchantFundedDiscount: boolean;
  /** Units of each line already claimed before. */
  claimedBefore: ReadonlyMap<string, number>;
  requested: ReadonlyMap<string, number>;
}): LineAmount[] {
  const lines = input.lines.filter((l) => l.quantity > 0);
  const bases = lines.map(
    (l) => l.lineTotalMinor - (input.merchantFundedDiscount ? l.discountShareMinor : 0n),
  );
  // A commission above the goods (a flat fee) is never given back beyond their value.
  const baseTotal = bases.reduce((a, b) => a + b, 0n);
  const commissions = splitByLargestRemainder(
    input.commissionMinor < baseTotal ? input.commissionMinor : baseTotal,
    bases,
  );
  return lines.flatMap((line, i) => {
    const take = input.requested.get(line.orderItemId) ?? 0;
    if (take <= 0) return [];
    const from = input.claimedBefore.get(line.orderItemId) ?? 0;
    const amount = share(line.lineTotalMinor - line.discountShareMinor, from, take, line.quantity);
    const commission = share(commissions[i]!, from, take, line.quantity);
    return [
      {
        orderItemId: line.orderItemId,
        quantity: take,
        amountMinor: amount,
        commissionMinor: commission < amount ? commission : amount,
      },
    ];
  });
}

/** Whether this claim takes every unit the customer received, none claimed before (D-074j). */
export const isWholeOrder = (
  lines: readonly OrderLine[],
  claimedBefore: ReadonlyMap<string, number>,
  requested: ReadonlyMap<string, number>,
): boolean =>
  lines
    .filter((l) => l.quantity > 0)
    .every(
      (l) =>
        (claimedBefore.get(l.orderItemId) ?? 0) === 0 &&
        requested.get(l.orderItemId) === l.quantity,
    );

export interface DecisionAmounts {
  amountMinor: bigint;
  merchantDebitMinor: bigint;
  commissionMinor: bigint;
  expenseMinor: bigint;
}

const min = (a: bigint, b: bigint) => (a < b ? a : b);

export type DecisionRefusal = 'NOTHING_TO_REFUND' | 'GOODWILL_NOT_SET' | 'GOODWILL_OWN_COURIER';

/**
 * What one of the four results gives back and who bears it. `room` is what the customer paid for
 * the order minus what claims already give back.
 */
export function decisionAmounts(input: {
  result: ClaimResult;
  /** Only for an unknown cause (D-074n). */
  goodwill: boolean;
  goodwillLimitMinor: bigint | null;
  ownCourier: boolean;
  itemsMinor: bigint;
  itemsCommissionMinor: bigint;
  deliveryFeeMinor: bigint;
  roomMinor: bigint;
}): DecisionAmounts | DecisionRefusal {
  const none = { amountMinor: 0n, merchantDebitMinor: 0n, commissionMinor: 0n, expenseMinor: 0n };
  const full = min(input.itemsMinor + input.deliveryFeeMinor, input.roomMinor);
  switch (input.result) {
    case 'NOT_PROVED':
      return none;
    case 'CAUSE_UNKNOWN': {
      if (!input.goodwill) return none;
      if (input.ownCourier) return 'GOODWILL_OWN_COURIER';
      if (input.goodwillLimitMinor === null) return 'GOODWILL_NOT_SET';
      const amount = min(min(input.goodwillLimitMinor, input.itemsMinor), input.roomMinor);
      if (amount <= 0n) return 'NOTHING_TO_REFUND';
      return { ...none, amountMinor: amount, expenseMinor: amount };
    }
    case 'STORE_AT_FAULT': {
      if (full <= 0n) return 'NOTHING_TO_REFUND';
      const commission = min(input.itemsCommissionMinor, full);
      return {
        amountMinor: full,
        merchantDebitMinor: full - commission,
        commissionMinor: commission,
        expenseMinor: 0n,
      };
    }
    case 'PLATFORM_AT_FAULT':
      if (full <= 0n) return 'NOTHING_TO_REFUND';
      return { ...none, amountMinor: full, expenseMinor: full };
  }
}

/**
 * Whether a result may be proposed now. An open claim waits for both answers or for the time to
 * answer to end; a replacement offer the customer never answered lapses at that same moment.
 */
export function readyToPropose(claim: {
  status: ClaimStatus;
  answersDueAt: Date;
  now: Date;
  answered: boolean;
}): boolean {
  const timeUp = claim.now >= claim.answersDueAt;
  if (claim.status === 'OPEN') return claim.answered || timeUp;
  return claim.status === 'REPLACEMENT_OFFERED' && timeUp;
}
