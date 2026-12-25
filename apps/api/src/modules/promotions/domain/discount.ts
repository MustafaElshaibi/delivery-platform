import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Discount arithmetic (ADR-0048, D-071). Exact integers in minor units; pure domain code.
 *
 * - A percentage is half-up once on the eligible sum, then capped by the ceiling and the sum; a
 *   fixed amount is capped by the sum.
 * - Shares follow the largest-remainder method of payments-and-settlements.md §4 (ties go to the
 *   earlier line), so they add up to the discount and no share exceeds its line.
 * - When items are removed before acceptance a line keeps ceil(share × kept ÷ ordered).
 */

export type FundedBy = 'MERCHANT' | 'PLATFORM';

export interface DiscountTerms {
  type: 'PERCENTAGE' | 'FIXED';
  rateBps: number | null;
  maxDiscountMinor: bigint | null;
  amountMinor: bigint | null;
}

export interface DiscountLine {
  productId: string;
  lineTotalMinor: bigint;
}

export interface DiscountCandidate {
  id: string;
  fundedBy: FundedBy;
  terms: DiscountTerms;
  /** Null: every line is eligible. */
  productIds: readonly string[] | null;
  minItemsMinor: bigint | null;
  firstOrderOnly: boolean;
  /** Platform codes: chosen stores or store types; both empty = the whole market. */
  storeIds: readonly string[];
  storeTypes: readonly string[];
  /** Null: no budget. Otherwise what is neither reserved nor spent. */
  budgetLeftMinor: bigint | null;
  perCustomerLimit: number | null;
  /** This customer's reserved and spent uses. */
  customerUses: number;
}

export interface DiscountCart {
  storeId: string;
  storeType: string;
  /** True only when the customer has no earlier order that was not cancelled, rejected or expired. */
  firstOrder: boolean;
  lines: readonly DiscountLine[];
}

export type NotApplicable = 'NOT_APPLICABLE' | 'ALREADY_USED' | 'EXHAUSTED';

export type Evaluation =
  { ok: true; amountMinor: bigint; shares: bigint[] } | { ok: false; reason: NotApplicable };

const sum = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);

/** The discount of the terms on an eligible sum; never above it. */
export function discountAmount(terms: DiscountTerms, eligibleMinor: bigint): bigint {
  if (eligibleMinor <= 0n) return 0n;
  let amount: bigint;
  if (terms.type === 'PERCENTAGE') {
    amount = (eligibleMinor * BigInt(terms.rateBps ?? 0) * 2n + 10_000n) / 20_000n;
    if (terms.maxDiscountMinor !== null && amount > terms.maxDiscountMinor) {
      amount = terms.maxDiscountMinor;
    }
  } else {
    amount = terms.amountMinor ?? 0n;
  }
  return amount > eligibleMinor ? eligibleMinor : amount;
}

/** Largest remainder over the weights. `total` must not exceed their sum. */
export function splitByLargestRemainder(total: bigint, weights: readonly bigint[]): bigint[] {
  const whole = sum(weights);
  if (total < 0n || total > whole || weights.some((w) => w < 0n)) {
    throw new RangeError('the total must be between 0 and the sum of the weights');
  }
  if (total === 0n) return weights.map(() => 0n);
  const shares = weights.map((w) => (total * w) / whole);
  const byRemainder = weights
    .map((w, index) => ({ index, remainder: (total * w) % whole }))
    .sort((a, b) =>
      a.remainder === b.remainder ? a.index - b.index : a.remainder > b.remainder ? -1 : 1,
    );
  let left = total - sum(shares);
  for (const { index } of byRemainder) {
    if (left === 0n) break;
    shares[index]! += 1n;
    left -= 1n;
  }
  return shares;
}

/** A line's share after its quantity fell from `ordered` to `kept` (ADR-0048; D-015). */
export function keptShare(
  shareMinor: bigint,
  kept: number,
  ordered: number,
  rounding: 'up' | 'down' = 'up',
): bigint {
  if (!Number.isInteger(kept) || !Number.isInteger(ordered) || kept < 0 || kept > ordered) {
    throw new RangeError('kept must be between 0 and the ordered quantity');
  }
  const numerator = shareMinor * BigInt(kept);
  const denominator = BigInt(ordered);
  return rounding === 'up' ? (numerator + denominator - 1n) / denominator : numerator / denominator;
}

/** Whether a candidate applies to this cart, and what it is worth. */
export function evaluate(candidate: DiscountCandidate, cart: DiscountCart): Evaluation {
  const no = (reason: NotApplicable): Evaluation => ({ ok: false, reason });
  const chosen = candidate.storeIds.length + candidate.storeTypes.length > 0;
  if (
    chosen &&
    !candidate.storeIds.includes(cart.storeId) &&
    !candidate.storeTypes.includes(cart.storeType)
  ) {
    return no('NOT_APPLICABLE');
  }
  if (candidate.firstOrderOnly && !cart.firstOrder) return no('NOT_APPLICABLE');
  const itemsSubtotal = sum(cart.lines.map((l) => l.lineTotalMinor));
  if (candidate.minItemsMinor !== null && itemsSubtotal < candidate.minItemsMinor) {
    return no('NOT_APPLICABLE');
  }
  const products = candidate.productIds === null ? null : new Set(candidate.productIds);
  const weights = cart.lines.map((l) =>
    products === null || products.has(l.productId) ? l.lineTotalMinor : 0n,
  );
  const amountMinor = discountAmount(candidate.terms, sum(weights));
  if (amountMinor === 0n) return no('NOT_APPLICABLE');
  if (candidate.perCustomerLimit !== null && candidate.customerUses >= candidate.perCustomerLimit) {
    return no('ALREADY_USED');
  }
  // The discount is never cut to what is left of a budget.
  if (candidate.budgetLeftMinor !== null && amountMinor > candidate.budgetLeftMinor) {
    return no('EXHAUSTED');
  }
  return { ok: true, amountMinor, shares: splitByLargestRemainder(amountMinor, weights) };
}

export interface ChosenDiscount {
  candidate: DiscountCandidate;
  amountMinor: bigint;
  shares: bigint[];
}

/** The largest applicable offer; ties go to the lowest id. */
export function bestOffer(
  offers: readonly DiscountCandidate[],
  cart: DiscountCart,
): ChosenDiscount | null {
  let best: ChosenDiscount | null = null;
  for (const candidate of [...offers].sort((a, b) => (a.id < b.id ? -1 : 1))) {
    const result = evaluate(candidate, cart);
    if (!result.ok || (best && result.amountMinor <= best.amountMinor)) continue;
    best = { candidate, amountMinor: result.amountMinor, shares: result.shares };
  }
  return best;
}

export const PROMO_CODE_REFUSALS = {
  UNKNOWN: ['PROMO_CODE_UNKNOWN', 'This code is not valid.'],
  ENDED: ['PROMO_CODE_ENDED', 'This code is no longer available.'],
  EXHAUSTED: ['PROMO_CODE_EXHAUSTED', 'This code has been used up.'],
  NOT_APPLICABLE: ['PROMO_CODE_NOT_APPLICABLE', 'This code does not apply to this order.'],
  ALREADY_USED: ['PROMO_CODE_ALREADY_USED', 'You have already used this code.'],
  STORE_COURIER: [
    'PROMO_CODE_STORE_COURIER',
    'This code does not work at this store because it uses its own couriers.',
  ],
} as const;

export function promoCodeRefusal(reason: keyof typeof PROMO_CODE_REFUSALS): DomainError {
  const [code, message] = PROMO_CODE_REFUSALS[reason];
  return new DomainError('RULE_VIOLATION', code, message, [{ field: 'promoCode', issue: reason }]);
}

export const isPromoRefusal = (error: unknown): boolean =>
  error instanceof DomainError && error.code.startsWith('PROMO_CODE_');

/** Why the quote carries no discount, or not the code's (shown with the quote). */
export type PromoNotice = 'PROMO_STORE_OFFER_BETTER' | 'PROMO_DISCOUNT_EXCEEDS_TOTAL';
