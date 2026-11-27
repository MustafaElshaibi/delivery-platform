import { type PayoutRuleCandidate, payoutAmount, selectPayoutRule } from './payout-rules.js';

const AREA = '00000000-0000-0000-0000-0000000000a1';
const CITY = '00000000-0000-0000-0000-0000000000c1';
const MARKET = '00000000-0000-0000-0000-0000000000e1';
const now = new Date('2026-11-27T12:00:00Z');
const ctx = { serviceAreaId: AREA, cityId: CITY, marketId: MARKET };

function rule(over: Partial<PayoutRuleCandidate>): PayoutRuleCandidate {
  return {
    id: `${over.scope ?? 'MARKET'}-${over.version ?? 1}`,
    scope: 'MARKET',
    scopeId: MARKET,
    version: 1,
    strategy: 'FIXED',
    baseMinor: 60000n,
    perKmMinor: null,
    validFrom: new Date('2026-01-01T00:00:00Z'),
    validUntil: null,
    fixture: false,
    ...over,
  };
}

describe('courier payout rule selection (D-011)', () => {
  const opts = { allowFixtures: false };

  it('the delivery zone beats the city, which beats the market', () => {
    const rules = [
      rule({ scope: 'MARKET', scopeId: MARKET }),
      rule({ scope: 'CITY', scopeId: CITY }),
      rule({ scope: 'SERVICE_AREA', scopeId: AREA }),
    ];
    expect(selectPayoutRule(rules, ctx, now, opts)?.scope).toBe('SERVICE_AREA');
    expect(selectPayoutRule(rules.slice(0, 2), ctx, now, opts)?.scope).toBe('CITY');
  });

  it('a delivery without a known zone falls back to the city, then the market', () => {
    const rules = [rule({ scope: 'SERVICE_AREA', scopeId: AREA }), rule({ scope: 'MARKET' })];
    expect(selectPayoutRule(rules, { ...ctx, serviceAreaId: null }, now, opts)?.scope).toBe(
      'MARKET',
    );
  });

  it('the highest current version wins; future and retired versions do not apply', () => {
    const rules = [
      rule({ version: 1 }),
      rule({ version: 2, validUntil: new Date('2026-11-27T11:00:00Z') }),
      rule({ version: 3, validFrom: new Date('2026-11-28T00:00:00Z') }),
    ];
    expect(selectPayoutRule(rules, ctx, now, opts)?.version).toBe(1);
  });

  it('fixtures only outside production; nothing applicable is null, never a default', () => {
    const rules = [rule({ fixture: true })];
    expect(selectPayoutRule(rules, ctx, now, { allowFixtures: false })).toBeNull();
    expect(selectPayoutRule(rules, ctx, now, { allowFixtures: true })?.fixture).toBe(true);
    expect(selectPayoutRule([rule({ scopeId: CITY })], ctx, now, opts)).toBeNull();
  });
});

describe('courier pay amount', () => {
  it('FIXED pays the base whatever the distance', () => {
    expect(payoutAmount({ strategy: 'FIXED', baseMinor: 60000n, perKmMinor: null }, 12_345)).toBe(
      60000n,
    );
  });

  it('BASE_PLUS_DISTANCE adds the per-km amount, rounded half up to a minor unit', () => {
    const r = { strategy: 'BASE_PLUS_DISTANCE' as const, baseMinor: 40000n, perKmMinor: 10000n };
    expect(payoutAmount(r, 2400)).toBe(64000n);
    expect(payoutAmount(r, 0)).toBe(40000n);
    // 15 per km over 100 m = 1.5 minor → 2; over 33 m = 0.495 → 0.
    const small = { ...r, baseMinor: 0n, perKmMinor: 15n };
    expect(payoutAmount(small, 100)).toBe(2n);
    expect(payoutAmount(small, 33)).toBe(0n);
  });

  it('refuses a fractional or negative distance', () => {
    const r = { strategy: 'BASE_PLUS_DISTANCE' as const, baseMinor: 1n, perKmMinor: 1n };
    expect(() => payoutAmount(r, -1)).toThrow(RangeError);
    expect(() => payoutAmount(r, 1.5)).toThrow(RangeError);
  });
});
