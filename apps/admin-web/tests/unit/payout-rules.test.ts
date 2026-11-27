import { describe, expect, it } from 'vitest';
import { ruleStates } from '../../src/lib/payout-rules';

const now = Date.parse('2026-11-27T12:00:00Z');
const rule = (id: string, over: Partial<Parameters<typeof ruleStates>[0][number]> = {}) => ({
  id,
  scope: 'MARKET',
  scopeId: 'm1',
  version: 1,
  validFrom: '2026-11-01T00:00:00Z',
  validUntil: null as string | null,
  ...over,
});

describe('courier pay rule states (T-DELIVERY-010)', () => {
  it('the highest current version of a scope is in force; older ones are replaced', () => {
    const states = ruleStates(
      [
        rule('a', { version: 1 }),
        rule('b', { version: 2 }),
        rule('c', { scope: 'CITY', scopeId: 'c1' }),
      ],
      now,
    );
    expect(Object.fromEntries(states)).toEqual({ a: 'SUPERSEDED', b: 'CURRENT', c: 'CURRENT' });
  });

  it('ended and future versions are not in force; the previous version applies again', () => {
    const states = ruleStates(
      [
        rule('a', { version: 1 }),
        rule('b', { version: 2, validUntil: '2026-11-27T11:00:00Z' }),
        rule('c', { version: 3, validFrom: '2026-11-28T00:00:00Z' }),
      ],
      now,
    );
    expect(Object.fromEntries(states)).toEqual({ a: 'CURRENT', b: 'ENDED', c: 'SCHEDULED' });
  });
});
