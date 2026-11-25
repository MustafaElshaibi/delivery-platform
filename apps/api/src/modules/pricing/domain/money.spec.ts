import { DomainError } from '../../../common/errors/domain-error.js';
import { divideHalfUp, MONEY_MAX_MINOR, Money, sumMoney } from './money.js';

const M = 'market-aden';
const yer = (minor: bigint | string) => Money.of(minor, 'YER', M);

function codeOf(fn: () => unknown): string | undefined {
  try {
    fn();
  } catch (error) {
    return error instanceof DomainError ? error.code : 'NOT_A_DOMAIN_ERROR';
  }
  return undefined;
}

describe('Money (D-003a worked examples, docs/pricing-and-inventory.md)', () => {
  it('percentage rounds half-up once', () => {
    expect(yer(244950n).percentage(1500).minor).toBe(36743n); // 36742.5
    expect(yer(244949n).percentage(1500).minor).toBe(36742n); // 36742.35
    expect(yer(0n).percentage(1500).minor).toBe(0n);
    expect(yer(1000n).percentage(10_000).minor).toBe(1000n);
  });

  it('cash rounding is half-up to the market increment, with a signed adjustment line', () => {
    expect(yer(309950n).roundForCash(100n)).toEqual({
      rounded: yer(310000n),
      adjustmentMinor: 50n,
    });
    expect(yer(309940n).roundForCash(100n)).toEqual({
      rounded: yer(309900n),
      adjustmentMinor: -40n,
    });
    expect(yer(310000n).roundForCash(100n)).toEqual({ rounded: yer(310000n), adjustmentMinor: 0n });
    expect(yer(15n).roundForCash(10n).rounded.minor).toBe(20n); // .5 → up
    expect(yer(7n).roundForCash(1n).adjustmentMinor).toBe(0n); // increment 1 = exact
  });

  it('allocates with the largest remainder; ties go to the earlier line', () => {
    const shares = (total: bigint, weights: bigint[]) =>
      yer(total)
        .allocate(weights)
        .map((m) => m.minor);
    expect(shares(20000n, [139975n, 124975n])).toEqual([10566n, 9434n]);
    expect(shares(15000n, [139975n, 124975n])).toEqual([7925n, 7075n]);
    expect(shares(1n, [1n, 1n, 1n])).toEqual([1n, 0n, 0n]);
    expect(shares(10n, [1n, 1n, 1n])).toEqual([4n, 3n, 3n]);
    expect(shares(0n, [5n, 7n])).toEqual([0n, 0n]);
    expect(shares(7n, [0n, 3n])).toEqual([0n, 7n]);
  });

  it('allocation always sums to the total (property check over many inputs)', () => {
    let seed = 42;
    const next = () => {
      seed = (seed * 1103515245 + 12345) % 2 ** 31;
      return seed;
    };
    for (let run = 0; run < 500; run += 1) {
      const total = BigInt(next() % 1_000_000);
      const weights = Array.from({ length: 1 + (next() % 8) }, () => BigInt(next() % 100_000));
      if (weights.reduce((a, w) => a + w, 0n) === 0n) weights[0] = 1n;
      const shares = yer(total).allocate(weights);
      expect(shares.reduce((a, s) => a + s.minor, 0n)).toBe(total);
      for (const s of shares) expect(s.minor).toBeGreaterThanOrEqual(0n);
    }
  });

  it('refuses undefined allocations', () => {
    expect(() => yer(10n).allocate([])).toThrow(RangeError);
    expect(() => yer(10n).allocate([0n, 0n])).toThrow(RangeError);
    expect(() => yer(10n).allocate([1n, -1n])).toThrow(RangeError);
  });

  it('never combines currencies or markets (even with the same currency code)', () => {
    expect(codeOf(() => yer(1n).plus(Money.of(1n, 'USD', M)))).toBe('CURRENCY_MISMATCH');
    expect(codeOf(() => yer(1n).plus(Money.of(1n, 'YER', 'market-sanaa')))).toBe('MARKET_MISMATCH');
    expect(codeOf(() => yer(5n).minus(Money.of(1n, 'YER', 'market-sanaa')))).toBe(
      'MARKET_MISMATCH',
    );
  });

  it('keeps every amount within 0 … 10^15', () => {
    expect(yer(MONEY_MAX_MINOR).minor).toBe(10n ** 15n);
    expect(codeOf(() => yer(MONEY_MAX_MINOR + 1n))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => yer(-1n))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => yer(MONEY_MAX_MINOR).plus(yer(1n)))).toBe('MONEY_OUT_OF_RANGE');
    expect(codeOf(() => yer(10n ** 13n).times(1000))).toBe('MONEY_OUT_OF_RANGE');
    expect(yer(10n ** 12n).times(1000).minor).toBe(10n ** 15n);
  });

  it('never goes negative; discounts larger than the amount are refused', () => {
    expect(yer(100n).minus(yer(100n)).minor).toBe(0n);
    expect(codeOf(() => yer(100n).minus(yer(101n)))).toBe('MONEY_NEGATIVE');
    expect(yer(100n).differenceFrom(yer(101n))).toBe(-1n); // signed intermediate allowed
  });

  it('validates quantities, rates and API strings', () => {
    expect(yer(125000n).times(3).minor).toBe(375000n);
    expect(codeOf(() => yer(1n).times(0))).toBe('INVALID_QUANTITY');
    expect(codeOf(() => yer(1n).times(1001))).toBe('INVALID_QUANTITY');
    expect(codeOf(() => yer(1n).times(1.5))).toBe('INVALID_QUANTITY');
    expect(codeOf(() => yer(1n).percentage(10_001))).toBe('INVALID_RATE');
    expect(codeOf(() => yer(1n).percentage(12.5))).toBe('INVALID_RATE');
    expect(yer('1280000').minor).toBe(1280000n);
    expect(codeOf(() => yer('12.5'))).toBe('INVALID_AMOUNT');
    expect(codeOf(() => yer('-5'))).toBe('INVALID_AMOUNT');
    expect(codeOf(() => yer('12345678901234567'))).toBe('INVALID_AMOUNT');
  });

  it('serialises as a decimal string with its currency', () => {
    expect(JSON.parse(JSON.stringify({ total: yer(310000n) }))).toEqual({
      total: { amountMinor: '310000', currency: 'YER' },
    });
  });

  it('sums lists and handles the empty list', () => {
    expect(sumMoney([yer(1n), yer(2n), yer(3n)], yer(0n)).minor).toBe(6n);
    expect(sumMoney([], Money.zero('YER', M)).minor).toBe(0n);
  });

  it('divides half-up exactly', () => {
    expect(divideHalfUp(5n, 2n)).toBe(3n);
    expect(divideHalfUp(4n, 2n)).toBe(2n);
    expect(divideHalfUp(1n, 3n)).toBe(0n);
    expect(divideHalfUp(2n, 3n)).toBe(1n);
    expect(() => divideHalfUp(1n, 0n)).toThrow(RangeError);
  });
});
