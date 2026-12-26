import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Versioned pricing-rule selection (D-011, docs/pricing-and-inventory.md "Versioned rules and
 * precedence"). Most specific scope first: branch > merchant > service area > city > business
 * category (commission only) > market; within a scope, an active promotion before the standard
 * rate, then the highest version whose validity window contains the instant. No rule → an
 * explicit PRICING_NOT_CONFIGURED, never a hidden default. Development fixtures (`fixture: true`)
 * are never used in production. Pure domain code.
 */

/** Every scope, most specific first; each kind of rule uses a subset. */
export const PRICING_SCOPES = [
  'STORE',
  'MERCHANT',
  'ZONE_PAIR',
  'SERVICE_AREA',
  'CITY',
  'CATEGORY',
  'MARKET',
] as const;
export type PricingScope = (typeof PRICING_SCOPES)[number];

/** Delivery fees are not set by business category. */
export const DELIVERY_FEE_SCOPES = [
  'STORE',
  'MERCHANT',
  'ZONE_PAIR',
  'SERVICE_AREA',
  'CITY',
  'MARKET',
] as const;

/** Commission does not depend on where the order travels from. */
export const COMMISSION_SCOPES = [
  'STORE',
  'MERCHANT',
  'SERVICE_AREA',
  'CITY',
  'CATEGORY',
  'MARKET',
] as const;

/** A store type code (D-068): category rates are set per store type. */
export type BusinessCategory = string;

/** Where an order is priced: one id per scope (the service area may be unknown). */
export interface PricingContext {
  storeId: string;
  merchantId: string;
  serviceAreaId: string | null;
  cityId: string;
  marketId: string;
  storeKind: BusinessCategory;
  /** The zone the branch is in (null: outside every zone, or not relevant). */
  originAreaId?: string | null;
}

export interface CandidateRule {
  id: string;
  scope: PricingScope;
  scopeId: string;
  version: number;
  validFrom: Date;
  validUntil: Date | null;
  fixture: boolean;
  /** CATEGORY rules only. */
  storeKind?: BusinessCategory | null;
  promotional?: boolean;
  /** ZONE_PAIR rules only. */
  originAreaId?: string | null;
}

export function scopeIdFor(context: PricingContext, scope: PricingScope): string | null {
  switch (scope) {
    case 'STORE':
      return context.storeId;
    case 'MERCHANT':
      return context.merchantId;
    case 'ZONE_PAIR':
      return context.originAreaId ? context.serviceAreaId : null;
    case 'SERVICE_AREA':
      return context.serviceAreaId;
    case 'CITY':
      return context.cityId;
    case 'CATEGORY':
    case 'MARKET':
      return context.marketId;
  }
}

export function pricingNotConfigured(kind: string): DomainError {
  return new DomainError(
    'RULE_VIOLATION',
    'PRICING_NOT_CONFIGURED',
    'Pricing is not configured for this store.',
    [
      {
        field: kind,
        issue: 'no active rule at any scope (store, merchant, area, city, category, market)',
      },
    ],
  );
}

/** The rule that applies, or null when none does at any scope. */
export function findRule<R extends CandidateRule>(
  candidates: readonly R[],
  context: PricingContext,
  at: Date,
  options: { allowFixtures: boolean },
): R | null {
  for (const scope of PRICING_SCOPES) {
    const scopeId = scopeIdFor(context, scope);
    if (!scopeId) continue;
    const applicable = candidates
      .filter(
        (r) =>
          r.scope === scope &&
          r.scopeId === scopeId &&
          (scope !== 'CATEGORY' || r.storeKind === context.storeKind) &&
          (scope !== 'ZONE_PAIR' || r.originAreaId === context.originAreaId) &&
          (options.allowFixtures || !r.fixture) &&
          r.validFrom.getTime() <= at.getTime() &&
          (r.validUntil === null || r.validUntil.getTime() > at.getTime()),
      )
      .sort(
        (a, b) =>
          Number(b.promotional ?? false) - Number(a.promotional ?? false) || b.version - a.version,
      );
    if (applicable[0]) return applicable[0];
  }
  return null;
}

export function selectRule<R extends CandidateRule>(
  kind: string,
  candidates: readonly R[],
  context: PricingContext,
  at: Date,
  options: { allowFixtures: boolean },
): R {
  const rule = findRule(candidates, context, at, options);
  if (!rule) throw pricingNotConfigured(kind);
  return rule;
}
