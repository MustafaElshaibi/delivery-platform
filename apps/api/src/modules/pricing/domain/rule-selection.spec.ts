import type { DomainError } from '../../../common/errors/domain-error.js';
import { type CandidateRule, type PricingContext, findRule, selectRule } from './rule-selection.js';

const ctx: PricingContext = {
  storeId: 'store-1',
  merchantId: 'merchant-1',
  serviceAreaId: 'area-1',
  cityId: 'city-1',
  marketId: 'market-1',
  storeKind: 'RESTAURANT',
};
const now = new Date('2026-11-25T12:00:00Z');
const past = new Date('2026-01-01T00:00:00Z');
const future = new Date('2027-01-01T00:00:00Z');

let n = 0;
function rule(partial: Partial<CandidateRule>): CandidateRule {
  n += 1;
  return {
    id: `r${n}`,
    scope: 'MARKET',
    scopeId: 'market-1',
    version: 1,
    validFrom: past,
    validUntil: null,
    fixture: false,
    ...partial,
  };
}
const pick = (rules: CandidateRule[], allowFixtures = true) =>
  selectRule('deliveryFee', rules, ctx, now, { allowFixtures }).id;

describe('Pricing rule selection (D-011 precedence)', () => {
  it('prefers the most specific scope: branch > merchant > area > city > market', () => {
    const market = rule({ scope: 'MARKET', scopeId: 'market-1' });
    const city = rule({ scope: 'CITY', scopeId: 'city-1' });
    const area = rule({ scope: 'SERVICE_AREA', scopeId: 'area-1' });
    const merchant = rule({ scope: 'MERCHANT', scopeId: 'merchant-1' });
    const store = rule({ scope: 'STORE', scopeId: 'store-1' });
    expect(pick([market, city, area, merchant, store])).toBe(store.id);
    expect(pick([market, city, area, merchant])).toBe(merchant.id);
    expect(pick([market, city, area])).toBe(area.id);
    expect(pick([market, city])).toBe(city.id);
    expect(pick([market])).toBe(market.id);
  });

  it('ignores rules of other stores, merchants, areas, cities and markets', () => {
    const other = [
      rule({ scope: 'STORE', scopeId: 'store-2' }),
      rule({ scope: 'MERCHANT', scopeId: 'merchant-2' }),
      rule({ scope: 'SERVICE_AREA', scopeId: 'area-2' }),
      rule({ scope: 'CITY', scopeId: 'city-2' }),
      rule({ scope: 'MARKET', scopeId: 'market-2' }),
    ];
    const mine = rule({ scope: 'MARKET', scopeId: 'market-1' });
    expect(pick([...other, mine])).toBe(mine.id);
  });

  it('uses the newest valid version within a scope', () => {
    const v1 = rule({ scope: 'CITY', scopeId: 'city-1', version: 1 });
    const v2 = rule({ scope: 'CITY', scopeId: 'city-1', version: 2 });
    const v3Later = rule({ scope: 'CITY', scopeId: 'city-1', version: 3, validFrom: future });
    const v4Retired = rule({ scope: 'CITY', scopeId: 'city-1', version: 4, validUntil: now });
    expect(pick([v1, v2, v3Later, v4Retired])).toBe(v2.id);
  });

  it('skips a scope with only expired or future rules and falls back to a broader one', () => {
    const expired = rule({ scope: 'STORE', scopeId: 'store-1', validUntil: now });
    const market = rule({ scope: 'MARKET', scopeId: 'market-1' });
    expect(pick([expired, market])).toBe(market.id);
  });

  it('without a service area, area rules are not considered', () => {
    const area = rule({ scope: 'SERVICE_AREA', scopeId: 'area-1' });
    const city = rule({ scope: 'CITY', scopeId: 'city-1' });
    const id = selectRule('deliveryFee', [area, city], { ...ctx, serviceAreaId: null }, now, {
      allowFixtures: true,
    }).id;
    expect(id).toBe(city.id);
  });

  it('finds nothing, without an error, when no rule applies (store cards)', () => {
    const elsewhere = rule({ scope: 'CITY', scopeId: 'city-2' });
    const city = rule({ scope: 'CITY', scopeId: 'city-1' });
    const options = { allowFixtures: true };
    expect(findRule([elsewhere], ctx, now, options)).toBeNull();
    expect(findRule([elsewhere, city], ctx, now, options)?.id).toBe(city.id);
  });

  it('never uses development fixtures when fixtures are not allowed (production)', () => {
    const fixtureStore = rule({ scope: 'STORE', scopeId: 'store-1', fixture: true });
    const realMarket = rule({ scope: 'MARKET', scopeId: 'market-1' });
    expect(pick([fixtureStore, realMarket], true)).toBe(fixtureStore.id);
    expect(pick([fixtureStore, realMarket], false)).toBe(realMarket.id);
    let error: DomainError | undefined;
    try {
      pick([fixtureStore], false);
    } catch (e) {
      error = e as DomainError;
    }
    expect(error?.code).toBe('PRICING_NOT_CONFIGURED');
  });

  it('no rule at any scope is an explicit error, never a default', () => {
    expect(() => pick([])).toThrow(expect.objectContaining({ code: 'PRICING_NOT_CONFIGURED' }));
  });
});
