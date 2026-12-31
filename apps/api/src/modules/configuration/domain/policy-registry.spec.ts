import {
  countrySubjectId,
  PLATFORM_SUBJECT,
  POLICY_SCOPES,
  SCOPE_PRECEDENCE,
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

  it('cash order limits are off by default and take only consistent values (D-021)', () => {
    const value = POLICIES['customer.cash_value_limit'];
    const frequency = POLICIES['customer.cash_frequency_limit'];
    expect([value.defaultValue, frequency.defaultValue]).toEqual([null, null]);
    const yer = (amountMinor: string) => ({ amountMinor, currency: 'YER' });
    for (const ok of [
      {},
      { newMaxPayable: yer('100') },
      { newMaxPayable: yer('100'), establishedMaxPayable: yer('100') },
    ]) {
      expect(value.schema.safeParse(ok).success).toBe(true);
    }
    for (const bad of [
      { newMaxPayable: yer('0') },
      { establishedMaxPayable: yer('100') },
      { newMaxPayable: yer('101'), establishedMaxPayable: yer('100') },
      {
        newMaxPayable: yer('1'),
        establishedMaxPayable: { amountMinor: '2', currency: 'SAR' },
      },
    ]) {
      expect(value.schema.safeParse(bad).success).toBe(false);
    }
    expect(frequency.schema.safeParse({}).success).toBe(true);
    expect(frequency.schema.safeParse({ maxOrders: 3, windowHours: 24 }).success).toBe(true);
    for (const bad of [{ maxOrders: 3 }, { windowHours: 24 }, { maxOrders: 0, windowHours: 1 }]) {
      expect(frequency.schema.safeParse(bad).success).toBe(false);
    }
  });

  it('allows card payment in tests and on staging only (test money, D-174)', () => {
    const methods = POLICIES['payment.methods'].schema;
    const previous = process.env.NODE_ENV;
    try {
      process.env.NODE_ENV = 'production';
      expect(methods.safeParse({ cashOnDelivery: true, card: true }).success).toBe(false);
      expect(methods.safeParse({ cashOnDelivery: true, card: false }).success).toBe(true);
      expect(methods.safeParse({ cashOnDelivery: true }).success).toBe(true);
      process.env.NODE_ENV = 'development';
      expect(methods.safeParse({ cashOnDelivery: true, card: true }).success).toBe(false);
      for (const environment of ['test', 'staging']) {
        process.env.NODE_ENV = environment;
        expect(methods.safeParse({ cashOnDelivery: true, card: true }).success).toBe(true);
      }
    } finally {
      process.env.NODE_ENV = previous;
    }
  });

  it('online collection has no default and rejects out-of-range windows', () => {
    const def = POLICIES['payments.online_collection'];
    expect(def.defaultValue).toBeNull();
    const ok = {
      mode: 'CAPTURE_AT_CHECKOUT',
      paymentWindowSeconds: 900,
      expiryGraceSeconds: 60,
      maxAttemptsPerPayment: 3,
    };
    expect(def.schema.safeParse(ok).success).toBe(true);
    expect(def.schema.safeParse({ ...ok, paymentWindowSeconds: 60 }).success).toBe(false);
    expect(def.schema.safeParse({ ...ok, maxAttemptsPerPayment: 9 }).success).toBe(false);
    expect(def.schema.safeParse({ ...ok, mode: 'AUTHORIZE_THEN_CAPTURE' }).success).toBe(false);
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

  it('orders all nine scopes from courier down to platform (ADR-0028)', () => {
    expect(SCOPE_PRECEDENCE).toEqual([
      'COURIER',
      'STORE',
      'MERCHANT',
      'SERVICE_AREA',
      'CITY',
      'REGION',
      'MARKET',
      'COUNTRY',
      'PLATFORM',
    ]);
    // Removing the winner each time hands over to the next scope in that order.
    let rows: ScopedValue[] = POLICY_SCOPES.map((scope) => ({ scope, subjectId: 'x', value: {} }));
    for (const expected of SCOPE_PRECEDENCE) {
      expect(pickEffective(POLICY_SCOPES, rows)?.scope).toBe(expected);
      rows = rows.filter((r) => r.scope !== expected);
    }
  });

  it('money policies stay on scopes that have exactly one currency', () => {
    for (const key of POLICY_KEYS) {
      const def = POLICIES[key];
      if (!def.fields.some((f) => f.kind === 'money')) continue;
      // A city's market is fixed once created, so its cities and zones have one currency too.
      // A merchant has exactly one settlement market (D-004), so one currency as well.
      const oneCurrency = ['MARKET', 'CITY', 'SERVICE_AREA', 'COURIER', 'MERCHANT'];
      expect(def.scopes.every((s) => oneCurrency.includes(s))).toBe(true);
    }
  });

  it('names the subject of each scope from the context', () => {
    expect(countrySubjectId('YE')).toBe('00000000-0000-0000-0000-000000005945');
    expect(subjectIn('COUNTRY', { countryCode: 'YE' })).toBe(countrySubjectId('YE'));
    expect(subjectIn('SERVICE_AREA', { serviceAreaId: 'a' })).toBe('a');
    expect(subjectIn('MERCHANT', { storeId: 's' })).toBeUndefined();
    expect(subjectIn('PLATFORM', {})).toBe(PLATFORM_SUBJECT);
    expect(subjectIn('MARKET', { marketId: 'm' })).toBe('m');
    expect(subjectIn('CITY', { marketId: 'm' })).toBeUndefined();
  });
});
