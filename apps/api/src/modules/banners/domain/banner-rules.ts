/**
 * Home banner rules (T-CONTENT-001, D-070). Framework-free.
 */
import { DomainError } from '../../../common/errors/domain-error.js';

/** The most banners one market keeps (not counting removed ones). It bounds the customer's list. */
export const BANNERS_PER_MARKET = 100;
export const ALT_TEXT_MAX = 150;
export const POSITION_MAX = 100_000;

export type BannerState = 'OFF' | 'SCHEDULED' | 'ACTIVE' | 'ENDED';

/** Where a banner stands at `now`. A banner runs from its start up to, not including, its end. */
export function bannerState(
  banner: { enabled: boolean; startsAt: Date; endsAt: Date },
  now: Date,
): BannerState {
  if (now >= banner.endsAt) return 'ENDED';
  if (!banner.enabled) return 'OFF';
  return now < banner.startsAt ? 'SCHEDULED' : 'ACTIVE';
}

export function assertPeriod(startsAt: Date, endsAt: Date): void {
  if (!(endsAt.getTime() > startsAt.getTime())) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'The period is not valid.', [
      { field: 'endsAt', issue: 'must be after startsAt' },
    ]);
  }
}

/** Alternative text, trimmed and with single spaces; never empty. */
export function altText(value: string, field: 'altAr' | 'altEn'): string {
  const text = value.replace(/\s+/g, ' ').trim();
  if (text.length < 1 || text.length > ALT_TEXT_MAX) {
    throw new DomainError('INVALID_INPUT', 'VALIDATION_FAILED', 'The text is not valid.', [
      { field, issue: `1 to ${ALT_TEXT_MAX} characters` },
    ]);
  }
  return text;
}
