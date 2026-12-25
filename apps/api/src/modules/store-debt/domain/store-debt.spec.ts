import { debtEffect, debtOf, debtState } from './store-debt.js';

describe('store debt limit (D-074)', () => {
  it('a debt is what the store owes, never negative', () => {
    expect(debtOf(-500n)).toBe(500n);
    expect(debtOf(500n)).toBe(0n);
    expect(debtOf(0n)).toBe(0n);
  });

  it.each([
    [799n, 'OK'],
    [800n, 'WARNING'],
    [999n, 'WARNING'],
    [1000n, 'OVER'],
    [1001n, 'OVER'],
  ] as const)('a debt of %s against 1000 is %s', (debt, state) => {
    expect(debtState(debt, 1000n, 80)).toBe(state);
  });

  it('keeps large amounts exact and says when no limit is set', () => {
    const limit = 9_007_199_254_740_993n;
    expect(debtState(limit - 1n, limit, 100)).toBe('OK');
    expect(debtState(limit, limit, 100)).toBe('OVER');
    expect(debtState(limit, null, 80)).toBe('NO_LIMIT');
  });

  it('a limit of 0 allows no debt but never stops a store that owes nothing', () => {
    expect(debtState(0n, 0n, 80)).toBe('OK');
    expect(debtState(1n, 0n, 80)).toBe('OVER');
  });

  it('affects only branches with their own couriers', () => {
    expect(debtEffect('PLATFORM_ONLY', true, false)).toBe('NONE');
    expect(debtEffect('STORE_ONLY', true, true)).toBe('REFUSE');
    expect(debtEffect('STORE_FIRST_THEN_PLATFORM', true, true)).toBe('SKIP_STORE_COURIERS');
    expect(debtEffect('STORE_FIRST_THEN_PLATFORM', true, false)).toBe('REFUSE');
    expect(debtEffect('STORE_ONLY', false, false)).toBe('NONE');
  });
});
