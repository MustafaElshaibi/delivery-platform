import { DomainError } from '../../../common/errors/domain-error.js';
import type { DiscountTerms } from './discount.js';

/** Rules for making and moving a promotion (ADR-0048). Pure domain code. */

export type PromotionStatusValue = 'DRAFT' | 'ACTIVE' | 'PAUSED' | 'ENDED';
export type PromotionMove = 'activate' | 'pause' | 'resume' | 'end' | 'raise';

const invalid = (field: string, issue: string) =>
  new DomainError('INVALID_INPUT', 'PROMOTION_INVALID', 'The offer is not valid.', [
    { field, issue },
  ]);

export const overLimit = (field: string, issue: string) =>
  new DomainError('RULE_VIOLATION', 'PROMOTION_OVER_LIMIT', 'This is above the allowed limit.', [
    { field, issue },
  ]);

export const limitsNotConfigured = () =>
  new DomainError(
    'RULE_VIOLATION',
    'PROMOTION_LIMITS_NOT_CONFIGURED',
    'Offers and codes are not set up for this market.',
  );

export interface TermsInput {
  discountType: 'PERCENTAGE' | 'FIXED';
  rateBps?: number | null;
  maxDiscountMinor?: string | null;
  amountMinor?: string | null;
  startsAt: Date;
  endsAt: Date;
}

export function termsOf(input: TermsInput, now: Date): DiscountTerms {
  if (!(input.endsAt > input.startsAt)) throw invalid('endsAt', 'must be after the start');
  if (!(input.endsAt > now)) throw invalid('endsAt', 'must be in the future');
  const positive = (field: string, value: string) => {
    const minor = BigInt(value);
    if (minor < 1n || minor > 10n ** 15n) throw invalid(field, '1 to 10^15 minor units');
    return minor;
  };
  if (input.discountType === 'PERCENTAGE') {
    if (input.rateBps == null) throw invalid('rateBps', 'required for a percentage');
    if (input.amountMinor != null) throw invalid('amountMinor', 'not for a percentage');
    return {
      type: 'PERCENTAGE',
      rateBps: input.rateBps,
      maxDiscountMinor:
        input.maxDiscountMinor == null
          ? null
          : positive('maxDiscountMinor', input.maxDiscountMinor),
      amountMinor: null,
    };
  }
  if (input.amountMinor == null) throw invalid('amountMinor', 'required for a fixed amount');
  if (input.rateBps != null || input.maxDiscountMinor != null) {
    throw invalid('rateBps', 'not for a fixed amount');
  }
  return {
    type: 'FIXED',
    rateBps: null,
    maxDiscountMinor: null,
    amountMinor: positive('amountMinor', input.amountMinor),
  };
}

const MOVES: Record<PromotionMove, readonly PromotionStatusValue[]> = {
  activate: ['DRAFT'],
  pause: ['ACTIVE'],
  resume: ['PAUSED'],
  end: ['DRAFT', 'ACTIVE', 'PAUSED'],
  raise: ['DRAFT', 'ACTIVE', 'PAUSED'],
};

export function assertMove(status: PromotionStatusValue, move: PromotionMove): void {
  if (MOVES[move].includes(status)) return;
  throw new DomainError(
    'CONFLICT',
    'PROMOTION_STATE_CONFLICT',
    `This cannot be done while it is ${status}.`,
    [{ field: 'status', issue: status }],
  );
}

export interface OfferLimits {
  maxOfferRateBps?: number | undefined;
  maxOfferDays?: number | undefined;
  maxOfferAmount?: { amountMinor: string; currency: string } | undefined;
}

/** A store offer stays within the market's limits; no limits, no offers. */
export function assertOfferWithinLimits(
  limits: OfferLimits | null,
  offer: { terms: DiscountTerms; startsAt: Date; endsAt: Date; currency: string },
): void {
  if (limits?.maxOfferRateBps === undefined || limits.maxOfferDays === undefined) {
    throw limitsNotConfigured();
  }
  if (offer.endsAt.getTime() - offer.startsAt.getTime() > limits.maxOfferDays * 86_400_000) {
    throw overLimit('endsAt', `at most ${limits.maxOfferDays} days`);
  }
  if (offer.terms.type === 'PERCENTAGE') {
    if ((offer.terms.rateBps ?? 0) > limits.maxOfferRateBps) {
      throw overLimit('rateBps', `at most ${limits.maxOfferRateBps}`);
    }
    return;
  }
  const highest = limits.maxOfferAmount;
  if (!highest || highest.currency !== offer.currency) throw limitsNotConfigured();
  if (offer.terms.amountMinor! > BigInt(highest.amountMinor)) {
    throw overLimit('amountMinor', `at most ${highest.amountMinor}`);
  }
}

/** Every quote of a store reads its running offers, so a store holds only so many. */
export const MAX_UNFINISHED_OFFERS_PER_STORE = 30;

export interface CodeLimits {
  maxCodeBudget?: { amountMinor: string; currency: string } | undefined;
  ownApprovalMaxBudget?: { amountMinor: string; currency: string } | undefined;
}

/**
 * Activating, resuming or raising a code: the budget is within the policy, and above the
 * own-approval amount the person approving is not the one who drafted it.
 */
export function assertCodeApproval(
  limits: CodeLimits | null,
  input: { budgetMinor: bigint; currency: string; createdBy: string; approvedBy: string },
): void {
  const { maxCodeBudget: highest, ownApprovalMaxBudget: own } = limits ?? {};
  if (!highest || !own || highest.currency !== input.currency || own.currency !== input.currency) {
    throw limitsNotConfigured();
  }
  if (input.budgetMinor > BigInt(highest.amountMinor)) {
    throw overLimit('budgetMinor', `at most ${highest.amountMinor}`);
  }
  if (input.budgetMinor > BigInt(own.amountMinor) && input.createdBy === input.approvedBy) {
    throw new DomainError(
      'FORBIDDEN',
      'FOUR_EYES_REQUIRED',
      'Another person must approve a budget of this size.',
    );
  }
}

/**
 * One approver raises a code only up to the own-approval budget, whoever drafted it and whatever
 * it was approved at before. A larger campaign is a new code that two people approve.
 */
export function assertCodeRaise(
  limits: CodeLimits | null,
  input: { budgetMinor: bigint; currency: string },
): void {
  const own = limits?.ownApprovalMaxBudget;
  if (!own || own.currency !== input.currency) throw limitsNotConfigured();
  if (input.budgetMinor > BigInt(own.amountMinor)) {
    throw new DomainError(
      'RULE_VIOLATION',
      'PROMOTION_RAISE_NEEDS_NEW_CODE',
      'A budget this large needs a new code that two people approve.',
      [{ field: 'budgetMinor', issue: `a raise goes up to ${own.amountMinor}` }],
    );
  }
}
