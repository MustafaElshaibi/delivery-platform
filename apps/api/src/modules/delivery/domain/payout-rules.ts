import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Courier pay per delivery (T-DELIVERY-010, D-011): versioned rules by delivery zone, city or
 * market, independent of the customer delivery fee. The most specific scope wins; within a scope,
 * the highest version whose validity window contains the instant. No rule → PAYOUT_NOT_CONFIGURED,
 * never a hidden default. Development fixtures are never used in production. Pure domain code.
 */

export const PAYOUT_SCOPES = ['SERVICE_AREA', 'CITY', 'MARKET'] as const;
export type PayoutScope = (typeof PAYOUT_SCOPES)[number];

export const PAYOUT_STRATEGIES = ['FIXED', 'BASE_PLUS_DISTANCE'] as const;
export type PayoutStrategy = (typeof PAYOUT_STRATEGIES)[number];

/** Upper bound of any amount (as pricing rules, D-003a). */
export const PAYOUT_MAX_MINOR = 10n ** 15n;

/** Where a delivery is paid: its drop-off zone (may be unknown), the branch's city, the market. */
export interface PayoutContext {
  serviceAreaId: string | null;
  cityId: string | null;
  marketId: string;
}

export interface PayoutRuleCandidate {
  id: string;
  scope: PayoutScope;
  scopeId: string;
  version: number;
  strategy: PayoutStrategy;
  baseMinor: bigint;
  perKmMinor: bigint | null;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
}

export function payoutScopeId(context: PayoutContext, scope: PayoutScope): string | null {
  switch (scope) {
    case 'SERVICE_AREA':
      return context.serviceAreaId;
    case 'CITY':
      return context.cityId;
    case 'MARKET':
      return context.marketId;
  }
}

export function payoutNotConfigured(): DomainError {
  return new DomainError(
    'RULE_VIOLATION',
    'PAYOUT_NOT_CONFIGURED',
    'Courier pay is not configured here: Finance must add a courier payout rule.',
    [{ field: 'payout', issue: 'no active rule for the delivery zone, city or market' }],
  );
}

/** The applicable rule, or null when none applies. */
export function selectPayoutRule<R extends PayoutRuleCandidate>(
  candidates: readonly R[],
  context: PayoutContext,
  at: Date,
  options: { allowFixtures: boolean },
): R | null {
  for (const scope of PAYOUT_SCOPES) {
    const scopeId = payoutScopeId(context, scope);
    if (!scopeId) continue;
    const applicable = candidates
      .filter(
        (r) =>
          r.scope === scope &&
          r.scopeId === scopeId &&
          (options.allowFixtures || !r.fixture) &&
          r.validFrom.getTime() <= at.getTime() &&
          (r.validUntil === null || r.validUntil.getTime() > at.getTime()),
      )
      .sort((a, b) => b.version - a.version);
    if (applicable[0]) return applicable[0];
  }
  return null;
}

/**
 * The pay of one delivery under a rule. FIXED: the base. BASE_PLUS_DISTANCE: the base plus the
 * per-km amount for the straight-line branch → drop-off distance (D-020: no road distance yet),
 * the distance part rounded half up to a whole minor unit (D-003a). Integer arithmetic only.
 */
export function payoutAmount(
  rule: Pick<PayoutRuleCandidate, 'strategy' | 'baseMinor' | 'perKmMinor'>,
  tripDistanceM: number,
): bigint {
  if (rule.strategy === 'FIXED') return rule.baseMinor;
  if (!Number.isInteger(tripDistanceM) || tripDistanceM < 0) {
    throw new RangeError(`trip distance must be a whole number of metres, got ${tripDistanceM}`);
  }
  const perKm = rule.perKmMinor ?? 0n;
  // perKm × metres / 1000, half up: (2 × perKm × m + 1000) / 2000, floored.
  const distancePart = (2n * perKm * BigInt(tripDistanceM) + 1000n) / 2000n;
  const total = rule.baseMinor + distancePart;
  return total > PAYOUT_MAX_MINOR ? PAYOUT_MAX_MINOR : total;
}
