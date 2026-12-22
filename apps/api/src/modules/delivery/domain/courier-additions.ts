import { DomainError } from '../../../common/errors/domain-error.js';
import {
  PAYOUT_MAX_MINOR,
  PAYOUT_SCOPES,
  type PayoutContext,
  payoutScopeId,
} from './payout-rules.js';

/**
 * Courier pay additions (T-DELIVERY-012, D-011): extra pay on top of the per-delivery pay.
 * Calculated kinds come from versioned rules entered by Finance (no built-in rates); the manual
 * kinds are proposed and approved by two different people. Pure domain code.
 */

/** Kinds a rule can price. */
export const ADDITION_RULE_KINDS = ['WAITING_TIME', 'FAILED_DELIVERY', 'RETURN_TRIP'] as const;
export type AdditionRuleKind = (typeof ADDITION_RULE_KINDS)[number];

/** Kinds a person proposes by hand. */
export const MANUAL_ADDITION_KINDS = ['BONUS', 'ADJUSTMENT'] as const;
export type ManualAdditionKind = (typeof MANUAL_ADDITION_KINDS)[number];

/** A rate of one courier (decided by a second person) beats zone, city and market. */
export const ADDITION_SCOPES = ['COURIER', ...PAYOUT_SCOPES] as const;
export type AdditionScope = (typeof ADDITION_SCOPES)[number];

/** Where a rate applies; without a courier, no courier rate applies. */
export interface AdditionContext extends PayoutContext {
  courierId?: string | null;
}

export function additionScopeId(context: AdditionContext, scope: AdditionScope): string | null {
  return scope === 'COURIER' ? (context.courierId ?? null) : payoutScopeId(context, scope);
}

export const ADDITION_MAX_MINOR = PAYOUT_MAX_MINOR;
export const MAX_GRACE_MINUTES = 1440;

export interface AdditionRuleCandidate {
  id: string;
  kind: string;
  scope: AdditionScope;
  scopeId: string;
  version: number;
  /** Only an APPROVED rate is ever used (courier rates start as PROPOSED). */
  status?: string;
  fixedMinor: bigint | null;
  perMinuteMinor: bigint | null;
  graceMinutes: number | null;
  capMinor: bigint | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
}

/** The applicable rule of a kind (courier, zone, city, market), or null: no addition is made. */
export function selectAdditionRule<R extends AdditionRuleCandidate>(
  candidates: readonly R[],
  kind: AdditionRuleKind,
  context: AdditionContext,
  at: Date,
  options: { allowFixtures: boolean },
): R | null {
  for (const scope of ADDITION_SCOPES) {
    const scopeId = additionScopeId(context, scope);
    if (!scopeId) continue;
    const applicable = candidates
      .filter(
        (r) =>
          r.kind === kind &&
          r.scope === scope &&
          r.scopeId === scopeId &&
          (r.status === undefined || r.status === 'APPROVED') &&
          (options.allowFixtures || !r.fixture) &&
          r.validFrom.getTime() <= at.getTime() &&
          (r.validUntil === null || r.validUntil.getTime() > at.getTime()),
      )
      .sort((a, b) => b.version - a.version);
    if (applicable[0]) return applicable[0];
  }
  return null;
}

/** Whole minutes between two instants (never negative; a partial minute is not paid). */
export function wholeMinutes(from: Date, to: Date): number {
  return Math.max(0, Math.floor((to.getTime() - from.getTime()) / 60_000));
}

export interface WaitingCalculation {
  waitedMinutes: number;
  graceMinutes: number;
  paidMinutes: number;
  amountMinor: bigint;
  capped: boolean;
}

/**
 * Waiting pay: whole minutes waited beyond the grace period times the per-minute rate, limited to
 * the cap when the rule has one. Zero when the wait stays within the grace period. Integer
 * arithmetic only.
 */
export function waitingAddition(
  rule: Pick<AdditionRuleCandidate, 'perMinuteMinor' | 'graceMinutes' | 'capMinor'>,
  waitedMinutes: number,
): WaitingCalculation {
  if (!Number.isInteger(waitedMinutes) || waitedMinutes < 0) {
    throw new RangeError(`waited minutes must be a whole number, got ${waitedMinutes}`);
  }
  const graceMinutes = rule.graceMinutes ?? 0;
  const paidMinutes = Math.max(0, waitedMinutes - graceMinutes);
  let amountMinor = BigInt(paidMinutes) * (rule.perMinuteMinor ?? 0n);
  let capped = false;
  if (rule.capMinor !== null && amountMinor > rule.capMinor) {
    amountMinor = rule.capMinor;
    capped = true;
  }
  if (amountMinor > ADDITION_MAX_MINOR) amountMinor = ADDITION_MAX_MINOR;
  return { waitedMinutes, graceMinutes, paidMinutes, amountMinor, capped };
}

/** Which calculated additions an incident resolution earns (the courier is not at fault). */
export function additionsForResolution(input: {
  resolution: 'RETURNED_TO_STORE' | 'DISPOSED' | 'LOST' | 'DELIVERED_LATER_BY_SUPPORT';
  responsibleParty: 'CUSTOMER' | 'COURIER' | 'MERCHANT' | 'PLATFORM' | 'UNDETERMINED';
}): AdditionRuleKind[] {
  // Delivered after all: the courier earns the delivery pay, not a failure payment.
  if (input.resolution === 'DELIVERED_LATER_BY_SUPPORT') return [];
  // A courier at fault, or a cause nobody has determined, earns nothing extra.
  if (input.responsibleParty === 'COURIER' || input.responsibleParty === 'UNDETERMINED') return [];
  return input.resolution === 'RETURNED_TO_STORE'
    ? ['FAILED_DELIVERY', 'RETURN_TRIP']
    : ['FAILED_DELIVERY'];
}

export function additionError(code: string, message: string, field?: string, issue?: string) {
  return new DomainError(
    'INVALID_INPUT',
    code,
    message,
    field && issue ? [{ field, issue }] : undefined,
  );
}
