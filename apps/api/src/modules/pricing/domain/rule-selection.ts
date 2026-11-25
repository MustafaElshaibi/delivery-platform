import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Versioned pricing-rule selection (D-011, docs/pricing-and-inventory.md "Versioned rules and
 * precedence"). Most specific scope first: branch > merchant > service area > city > market;
 * within a scope, the highest version whose validity window contains the instant. No rule → an
 * explicit PRICING_NOT_CONFIGURED, never a hidden default. Development fixtures (`fixture: true`)
 * are never used in production. Pure domain code.
 */

export const PRICING_SCOPES = ['STORE', 'MERCHANT', 'SERVICE_AREA', 'CITY', 'MARKET'] as const;
export type PricingScope = (typeof PRICING_SCOPES)[number];

/** Where an order is priced: one id per scope (the service area may be unknown). */
export interface PricingContext {
  storeId: string;
  merchantId: string;
  serviceAreaId: string | null;
  cityId: string;
  marketId: string;
}

export interface CandidateRule {
  id: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
}

export function scopeIdFor(context: PricingContext, scope: PricingScope): string | null {
  switch (scope) {
    case 'STORE':
      return context.storeId;
    case 'MERCHANT':
      return context.merchantId;
    case 'SERVICE_AREA':
      return context.serviceAreaId;
    case 'CITY':
      return context.cityId;
    case 'MARKET':
      return context.marketId;
  }
}

export function pricingNotConfigured(kind: string): DomainError {
  return new DomainError(
    'RULE_VIOLATION',
    'PRICING_NOT_CONFIGURED',
    'Pricing is not configured for this store.',
    [{ field: kind, issue: 'no active rule at any scope (store, merchant, area, city, market)' }],
  );
}

export function selectRule<R extends CandidateRule>(
  kind: string,
  candidates: readonly R[],
  context: PricingContext,
  at: Date,
  options: { allowFixtures: boolean },
): R {
  for (const scope of PRICING_SCOPES) {
    const scopeId = scopeIdFor(context, scope);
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
  throw pricingNotConfigured(kind);
}
