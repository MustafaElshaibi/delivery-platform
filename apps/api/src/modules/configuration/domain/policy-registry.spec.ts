import {
  PLATFORM_SUBJECT,
  pickEffective,
  POLICIES,
  POLICY_KEYS,
  type ScopedValue,
  subjectIn,
} from './policy-registry.js';

describe('policy registry (ADR-0012)', () => {
  it('approved defaults are valid against their own schemas', () => {
    for (const key of POLICY_KEYS) {
      const def = POLICIES[key];
      if (def.defaultValue !== null)
        expect(def.schema.safeParse(def.defaultValue).success).toBe(true);
    }
    expect(POLICIES['dispatch.radii'].defaultValue).toEqual({ stepsMeters: [3000, 5000, 8000] });
    expect(POLICIES['dispatch.timing'].defaultValue?.leadTimeMinutes).toBe(10);
    expect(POLICIES['customer.cash_orders'].defaultValue?.establishedAfterCompletedOrders).toBe(5);
    expect(POLICIES['merchant.invitation'].defaultValue).toEqual({ validityHours: 24 });
    expect(POLICIES['courier.cash_limit'].defaultValue).toBeNull(); // no approved amount
    expect(POLICIES['courier.cash_limit'].scopes).toEqual(['MARKET', 'COURIER']);
  });

  it('rejects out-of-range and inconsistent values', () => {
    const radii = POLICIES['dispatch.radii'].schema;
    expect(radii.safeParse({ stepsMeters: [5000, 3000] }).success).toBe(false); // not increasing
    expect(radii.safeParse({ stepsMeters: [0] }).success).toBe(false);
    expect(radii.safeParse({ stepsMeters: [3000], extra: 1 }).success).toBe(false); // strict
    const acceptance = POLICIES['order.acceptance'].schema;
    expect(acceptance.safeParse({ timeoutMinutes: 5, reminderMinutes: 5 }).success).toBe(false);
    const orders = POLICIES['customer.cash_orders'].schema;
    expect(
      orders.safeParse({
        newActiveOrders: 2,
        establishedActiveOrders: 1,
        establishedAfterCompletedOrders: 5,
        minAccountAgeDays: 0,
      }).success,
    ).toBe(false);
    const limit = POLICIES['courier.cash_limit'].schema;
    expect(limit.safeParse({ limit: { amountMinor: '5000000', currency: 'YER' } }).success).toBe(
      true,
    );
    expect(limit.safeParse({ limit: { amountMinor: '-1', currency: 'YER' } }).success).toBe(false);
    expect(limit.safeParse({ limit: { amountMinor: '1.5', currency: 'YER' } }).success).toBe(false);
    expect(limit.safeParse({ limit: { amountMinor: 5000, currency: 'YER' } }).success).toBe(false);
  });

  it('the most specific allowed scope with a value wins; a null override inherits', () => {
    const rows: ScopedValue[] = [
      { scope: 'PLATFORM', subjectId: PLATFORM_SUBJECT, value: { v: 'platform' } },
      { scope: 'MARKET', subjectId: 'm', value: { v: 'market' } },
      { scope: 'STORE', subjectId: 's', value: null }, // override removed
    ];
    const all = ['PLATFORM', 'MARKET', 'CITY', 'STORE'] as const;
    expect(pickEffective(all, rows)?.value).toEqual({ v: 'market' });
    expect(pickEffective(['PLATFORM'], rows)?.value).toEqual({ v: 'platform' });
    expect(pickEffective(['COURIER'], rows)).toBeNull();
    const withStore = [
      ...rows,
      { scope: 'STORE' as const, subjectId: 's2', value: { v: 'store' } },
    ];
    expect(pickEffective(all, withStore)?.value).toEqual({ v: 'store' });
  });

  it('names the subject of each scope from the context', () => {
    expect(subjectIn('PLATFORM', {})).toBe(PLATFORM_SUBJECT);
    expect(subjectIn('MARKET', { marketId: 'm' })).toBe('m');
    expect(subjectIn('CITY', { marketId: 'm' })).toBeUndefined();
  });
});
