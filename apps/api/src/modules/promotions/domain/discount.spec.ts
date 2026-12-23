import {
  bestOffer,
  type DiscountCandidate,
  type DiscountCart,
  discountAmount,
  type DiscountTerms,
  evaluate,
  keptShare,
  splitByLargestRemainder,
} from './discount.js';

const percentage = (rateBps: number, maxDiscountMinor: bigint | null = null): DiscountTerms => ({
  type: 'PERCENTAGE',
  rateBps,
  maxDiscountMinor,
  amountMinor: null,
});
const fixed = (amountMinor: bigint): DiscountTerms => ({
  type: 'FIXED',
  rateBps: null,
  maxDiscountMinor: null,
  amountMinor,
});
const offer = (id: string, over: Partial<DiscountCandidate> = {}): DiscountCandidate => ({
  id,
  fundedBy: 'MERCHANT',
  terms: fixed(100n),
  productIds: null,
  minItemsMinor: null,
  firstOrderOnly: false,
  storeIds: [],
  storeTypes: [],
  budgetLeftMinor: null,
  perCustomerLimit: null,
  customerUses: 0,
  ...over,
});
const cart: DiscountCart = {
  storeId: 's1',
  storeType: 'RESTAURANT',
  firstOrder: false,
  lines: [
    { productId: 'a', lineTotalMinor: 139975n },
    { productId: 'b', lineTotalMinor: 124975n },
  ],
};
const total = (values: readonly bigint[]) => values.reduce((a, b) => a + b, 0n);

describe('discount arithmetic (ADR-0048)', () => {
  it('matches the worked example of payments-and-settlements §4', () => {
    expect(splitByLargestRemainder(20_000n, [139_975n, 124_975n])).toEqual([10_566n, 9_434n]);
  });

  it('rounds a percentage half-up once, under the ceiling and the eligible sum', () => {
    expect(discountAmount(percentage(5000), 5n)).toBe(3n);
    expect(discountAmount(percentage(1000), 14n)).toBe(1n);
    expect(discountAmount(percentage(1000), 15n)).toBe(2n);
    expect(discountAmount(percentage(2000, 700n), 10_000n)).toBe(700n);
    expect(discountAmount(percentage(10_000), 321n)).toBe(321n);
    expect(discountAmount(fixed(500n), 200n)).toBe(200n);
    expect(discountAmount(fixed(500n), 0n)).toBe(0n);
  });

  it('takes the largest offer; ties go to the lowest id', () => {
    const offers = [
      offer('c', { terms: fixed(300n) }),
      offer('b', { terms: fixed(900n) }),
      offer('a', { terms: fixed(900n) }),
    ];
    expect(bestOffer(offers, cart)?.candidate.id).toBe('a');
    expect(bestOffer([], cart)).toBeNull();
  });

  it('checks the conditions', () => {
    const reason = (c: DiscountCandidate, k = cart) => {
      const r = evaluate(c, k);
      return r.ok ? 'OK' : r.reason;
    };
    expect(reason(offer('a', { minItemsMinor: 264_950n }))).toBe('OK');
    expect(reason(offer('a', { minItemsMinor: 264_951n }))).toBe('NOT_APPLICABLE');
    expect(reason(offer('a', { firstOrderOnly: true }))).toBe('NOT_APPLICABLE');
    expect(reason(offer('a', { firstOrderOnly: true }), { ...cart, firstOrder: true })).toBe('OK');
    expect(reason(offer('a', { storeIds: ['s2'] }))).toBe('NOT_APPLICABLE');
    expect(reason(offer('a', { storeIds: ['s1'] }))).toBe('OK');
    expect(reason(offer('a', { storeTypes: ['GROCERY'] }))).toBe('NOT_APPLICABLE');
    expect(reason(offer('a', { storeTypes: ['RESTAURANT'] }))).toBe('OK');
    expect(reason(offer('a', { productIds: ['zzz'] }))).toBe('NOT_APPLICABLE');
    expect(reason(offer('a', { perCustomerLimit: 1, customerUses: 1 }))).toBe('ALREADY_USED');
    expect(reason(offer('a', { budgetLeftMinor: 99n }))).toBe('EXHAUSTED');
    expect(reason(offer('a', { budgetLeftMinor: 100n }))).toBe('OK');
  });

  it('spreads a products discount over the chosen lines only', () => {
    const r = evaluate(offer('a', { terms: percentage(1000), productIds: ['b'] }), cart);
    expect(r).toEqual({ ok: true, amountMinor: 12_498n, shares: [0n, 12_498n] });
  });

  it('keeps ceil(share × kept ÷ ordered)', () => {
    expect(keptShare(10n, 1, 3)).toBe(4n);
    expect(keptShare(10n, 1, 3, 'down')).toBe(3n);
    expect(keptShare(10n, 3, 3)).toBe(10n);
    expect(keptShare(10n, 0, 3)).toBe(0n);
    expect(() => keptShare(10n, 4, 3)).toThrow(RangeError);
  });

  /** Seeded (mulberry32), so a failure reproduces. */
  function random(seed: number) {
    let a = seed;
    return (below: number) => {
      a = (a + 0x6d2b79f5) | 0;
      let t = Math.imul(a ^ (a >>> 15), 1 | a);
      t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
      return Math.floor((((t ^ (t >>> 14)) >>> 0) / 4294967296) * below);
    };
  }

  it('property: shares add up, stay within their lines, and removal never raises the total', () => {
    const next = random(20261223);
    for (let run = 0; run < 5000; run += 1) {
      const lines = Array.from({ length: 1 + next(6) }, (_, i) => {
        const unit = BigInt(1 + next(next(2) ? 50 : 500_000));
        const quantity = 1 + next(5);
        return { productId: `p${i}`, unit, quantity, lineTotalMinor: unit * BigInt(quantity) };
      });
      const terms = next(2)
        ? percentage(1 + next(10_000), next(3) ? null : BigInt(1 + next(100_000)))
        : fixed(BigInt(1 + next(2_000_000)));
      const productIds = next(2) ? null : lines.filter(() => next(2)).map((l) => l.productId);
      const result = evaluate(offer('a', { terms, productIds }), { ...cart, lines });
      if (!result.ok) continue;
      expect(total(result.shares)).toBe(result.amountMinor);
      result.shares.forEach((share, i) => {
        expect(share >= 0n && share <= lines[i]!.lineTotalMinor).toBe(true);
        if (productIds && !productIds.includes(lines[i]!.productId)) expect(share).toBe(0n);
      });
      const before = total(lines.map((l) => l.lineTotalMinor)) - result.amountMinor;
      let after = 0n;
      lines.forEach((line, i) => {
        const kept = next(line.quantity + 1);
        const share = keptShare(result.shares[i]!, kept, line.quantity);
        const lineTotal = line.unit * BigInt(kept);
        expect(share >= 0n && share <= lineTotal && share <= result.shares[i]!).toBe(true);
        after += lineTotal - share;
      });
      expect(after <= before).toBe(true);
    }
  });
});
