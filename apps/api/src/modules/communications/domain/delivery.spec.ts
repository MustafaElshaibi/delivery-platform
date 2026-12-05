import { selectChain, type RouteEntry } from './delivery.js';

const route = (providerCode: string, country: string | null, priority: number): RouteEntry => ({
  providerCode,
  adapter: providerCode,
  country,
  priority,
});

describe('selectChain', () => {
  const routes = [route('b', null, 2), route('a', null, 1), route('ye', 'YE', 5)];
  const codes = (country?: string) => selectChain(routes, country).map((r) => r.providerCode);

  it('uses a country chain instead of the default one', () => {
    expect(codes('YE')).toEqual(['ye']);
  });

  it('falls back to the default chain in priority order', () => {
    expect(codes('SA')).toEqual(['a', 'b']);
    expect(codes(undefined)).toEqual(['a', 'b']);
  });

  it('is empty when nothing is configured', () => {
    expect(selectChain([], 'YE')).toEqual([]);
  });
});
