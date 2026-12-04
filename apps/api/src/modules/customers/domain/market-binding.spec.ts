import { bindMarket } from './market-binding.js';

const a = { marketId: 'a', marketName: 'A' };
const b = { marketId: 'b', marketName: 'B' };

const code = (fn: () => unknown) => {
  try {
    fn();
  } catch (error) {
    return (error as { code: string }).code;
  }
  return null;
};

describe('bindMarket (DC-003)', () => {
  it('binds the only serving market, and nothing where none serves', () => {
    expect(bindMarket([a], undefined)).toBe('a');
    expect(bindMarket([], undefined)).toBeNull();
  });

  it('never guesses between markets', () => {
    expect(code(() => bindMarket([a, b], undefined))).toBe('MARKET_AMBIGUOUS');
    expect(bindMarket([a, b], 'b')).toBe('b');
  });

  it('refuses a choice that does not serve the pin', () => {
    expect(code(() => bindMarket([a], 'b'))).toBe('MARKET_NOT_SERVING_LOCATION');
    expect(code(() => bindMarket([], 'a'))).toBe('MARKET_NOT_SERVING_LOCATION');
  });
});
