/**
 * Store applications (T-MERCHANT-009, ADR-0049). Framework-free. The merchant's status is the
 * only state machine; an application's state is how that was decided.
 */

/** At most this many applications from one account in {@link APPLICATION_WINDOW_DAYS}. */
export const APPLICATION_LIMIT = 3;
export const APPLICATION_WINDOW_DAYS = 30;

export const APPLICATION_STATES = ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CLOSED'] as const;
export type ApplicationState = (typeof APPLICATION_STATES)[number];

export type ApplicationOutcome = Exclude<ApplicationState, 'PENDING_REVIEW'>;

export const applicationState = (outcome: ApplicationOutcome | null): ApplicationState =>
  outcome ?? 'PENDING_REVIEW';

/**
 * The first branch of an application. These are the settings the platform team or the owner can
 * change before it opens: platform delivery (who delivers is staff-only, D-014) and the same
 * preparation time the staff form starts with.
 */
export const APPLICATION_BRANCH_DEFAULTS = {
  deliveryMode: 'PLATFORM_ONLY',
  prepTimeMinutes: 20,
} as const;

/** Why an application was closed without a person's decision. */
export const ACCOUNT_SUSPENDED_REASON = "Closed: the applicant's account was suspended.";

export type RequiredDocumentState = 'MISSING' | 'SUBMITTED' | 'ACCEPTED' | 'REJECTED';

/** Where each required document stands: the best of what was uploaded for its type. */
export function requiredDocumentStates<T extends string>(
  required: readonly T[],
  uploaded: readonly { type: string; status: Exclude<RequiredDocumentState, 'MISSING'> }[],
): { type: T; status: RequiredDocumentState }[] {
  const ranked = ['ACCEPTED', 'SUBMITTED', 'REJECTED'] as const;
  return required.map((type) => ({
    type,
    status:
      ranked.find((s) => uploaded.some((d) => d.type === type && d.status === s)) ?? 'MISSING',
  }));
}
