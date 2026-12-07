import { matchOperator, providerHealth, selectChain, type RouteEntry } from './delivery.js';

const route = (
  providerCode: string,
  scope: Partial<RouteEntry> = {},
  priority = 0,
): RouteEntry => ({ providerCode, adapter: providerCode, country: null, priority, ...scope });

describe('selectChain', () => {
  const routes = [
    route('b', {}, 2),
    route('a', {}, 1),
    route('ye', { country: 'YE' }),
    route('market', { marketId: 'm1' }),
    route('op-2', { operatorId: 'o1' }, 1),
    route('op-1', { operatorId: 'o1' }, 0),
  ];
  const codes = (to: Parameters<typeof selectChain>[1]) =>
    selectChain(routes, to).map((r) => r.providerCode);

  it('prefers operator, then market, then country, then default', () => {
    expect(codes({ country: 'YE', marketId: 'm1', operatorId: 'o1' })).toEqual(['op-1', 'op-2']);
    expect(codes({ country: 'YE', marketId: 'm1' })).toEqual(['market']);
    expect(codes({ country: 'YE', marketId: 'm2', operatorId: 'o2' })).toEqual(['ye']);
    expect(codes({ country: 'SA' })).toEqual(['a', 'b']);
    expect(codes({})).toEqual(['a', 'b']);
  });

  it('is empty when nothing is configured', () => {
    expect(selectChain([], { country: 'YE' })).toEqual([]);
  });
});

describe('matchOperator', () => {
  const operators = [
    { id: 'short', country: 'YE', prefixes: ['7'] },
    { id: 'long', country: 'YE', prefixes: ['71', '77'] },
    { id: 'other', country: 'SA', prefixes: ['5'] },
  ];

  it('takes the longest prefix of the same country', () => {
    expect(matchOperator(operators, 'YE', '771234567')).toBe('long');
    expect(matchOperator(operators, 'YE', '731234567')).toBe('short');
    expect(matchOperator(operators, 'YE', '501234567')).toBeUndefined();
  });
});

describe('providerHealth', () => {
  it('reads the share of accepted attempts', () => {
    expect(providerHealth(0, 0)).toBe('NO_DATA');
    expect(providerHealth(3, 0)).toBe('FAILING');
    expect(providerHealth(10, 8)).toBe('DEGRADED');
    expect(providerHealth(10, 9)).toBe('HEALTHY');
  });
});
