import { DomainError } from '../../../common/errors/domain-error.js';

export interface ServingMarket {
  marketId: string;
  marketName: string;
}

/**
 * DC-003: which market an address pin is bound to. The customer's explicit choice must serve the
 * pin; without one, a single serving market is bound, none leaves it unbound, and several are
 * never guessed.
 */
export function bindMarket(
  serving: readonly ServingMarket[],
  chosen: string | undefined,
): string | null {
  if (chosen) {
    if (serving.some((m) => m.marketId === chosen)) return chosen;
    throw new DomainError(
      'RULE_VIOLATION',
      'MARKET_NOT_SERVING_LOCATION',
      'This service region does not deliver to that location.',
      [{ field: 'marketId', issue: 'not serving this location' }],
    );
  }
  if (serving.length > 1) {
    throw new DomainError(
      'CONFLICT',
      'MARKET_AMBIGUOUS',
      'Several service regions deliver here. Choose one.',
      serving.map((m) => ({ field: 'marketId', issue: `${m.marketId} ${m.marketName}` })),
    );
  }
  return serving[0]?.marketId ?? null;
}
