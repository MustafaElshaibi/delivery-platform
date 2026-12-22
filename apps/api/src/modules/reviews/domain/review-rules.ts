import { DomainError } from '../../../common/errors/domain-error.js';

/** Review rules (T-REVIEW-001, ADR-0042). Framework-free. */

export const COMMENT_MAX = 1000;
export const RATING_MIN = 1;
export const RATING_MAX = 5;
export const MODERATION_REASON_LENGTH = [3, 500] as const;

/** C0 and C1 controls except the line feed, and the bidirectional override characters. */
// eslint-disable-next-line no-control-regex
const FORBIDDEN = /[\u0000-\u0009\u000B-\u001F\u007F-\u009F\u202A-\u202E\u2066-\u2069]/;

function invalid(field: string, issue: string): DomainError {
  return new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', `${field} is not valid.`, [
    { field, issue },
  ]);
}

/**
 * Plain text: trimmed, Windows line ends normalised, control characters refused, at most
 * [max] characters (code points, as the database counts them). Blank means none.
 */
export function cleanText(
  value: string | null | undefined,
  field: string,
  max: number,
): string | null {
  if (value === null || value === undefined) return null;
  const text = value.replace(/\r\n/g, '\n');
  if (FORBIDDEN.test(text)) throw invalid(field, 'control characters are not allowed');
  const trimmed = text.trim();
  if (!trimmed) return null;
  if ([...trimmed].length > max) throw invalid(field, `at most ${max} characters`);
  return trimmed;
}

export const cleanComment = (value: string | null | undefined): string | null =>
  cleanText(value, 'comment', COMMENT_MAX);

export function moderationReason(value: string): string {
  const [min, max] = MODERATION_REASON_LENGTH;
  const text = cleanText(value, 'reason', max);
  if (!text || [...text].length < min) throw invalid('reason', `${min}–${max} characters`);
  return text;
}

/**
 * The average with one decimal, rounded half up, from integers only: no floating point.
 * Call only with a positive count.
 */
export function averageText(sum: bigint, count: number): string {
  const n = BigInt(count);
  const tenths = (sum * 20n + n) / (2n * n);
  return `${tenths / 10n}.${tenths % 10n}`;
}

export interface RatingSummary {
  /** One decimal, e.g. `4.3`. */
  average: string;
  count: number;
}

/** Null below the minimum number of reviews (and never for no review at all). */
export function ratingSummary(sum: bigint, count: number, minCount: number): RatingSummary | null {
  if (count < Math.max(1, minCount)) return null;
  return { average: averageText(sum, count), count };
}

/** Why a review cannot be created or edited (also the API's error code). */
export type ReviewBlock =
  | 'REVIEWS_DISABLED'
  | 'REVIEW_ORDER_NOT_COMPLETED'
  | 'REVIEW_ORDER_NOT_DELIVERED'
  | 'REVIEW_WINDOW_CLOSED'
  | 'REVIEW_EDIT_WINDOW_CLOSED'
  | 'REVIEW_HIDDEN';

const DAY_MS = 86_400_000;

/** Until when a completed order may first be reviewed. */
export const reviewDeadline = (completedAt: Date, windowDays: number): Date =>
  new Date(completedAt.getTime() + windowDays * DAY_MS);

export function creationBlock(input: {
  enabled: boolean;
  windowDays: number;
  orderStatus: string;
  completedAt: Date | null;
  delivered: boolean;
  now: Date;
}): ReviewBlock | null {
  if (!input.enabled) return 'REVIEWS_DISABLED';
  if (input.orderStatus !== 'COMPLETED' || !input.completedAt) return 'REVIEW_ORDER_NOT_COMPLETED';
  if (!input.delivered) return 'REVIEW_ORDER_NOT_DELIVERED';
  if (input.now >= reviewDeadline(input.completedAt, input.windowDays)) {
    return 'REVIEW_WINDOW_CLOSED';
  }
  return null;
}

export function editBlock(input: {
  enabled: boolean;
  hidden: boolean;
  editableUntil: Date;
  now: Date;
}): ReviewBlock | null {
  if (!input.enabled) return 'REVIEWS_DISABLED';
  if (input.hidden) return 'REVIEW_HIDDEN';
  if (input.now >= input.editableUntil) return 'REVIEW_EDIT_WINDOW_CLOSED';
  return null;
}

const MESSAGES: Record<ReviewBlock, string> = {
  REVIEWS_DISABLED: 'Reviews are not available.',
  REVIEW_ORDER_NOT_COMPLETED: 'Only a completed order can be reviewed.',
  REVIEW_ORDER_NOT_DELIVERED: 'Only a delivered order can be reviewed.',
  REVIEW_WINDOW_CLOSED: 'The time to review this order has passed.',
  REVIEW_EDIT_WINDOW_CLOSED: 'This review can no longer be edited.',
  REVIEW_HIDDEN: 'This review can no longer be edited.',
};

export const blocked = (reason: ReviewBlock): DomainError =>
  new DomainError('RULE_VIOLATION', reason, MESSAGES[reason]);
