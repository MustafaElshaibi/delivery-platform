import fc from 'fast-check';
import {
  CLAIM_RESULTS,
  claimLineAmounts,
  decisionAmounts,
  isWholeOrder,
  type OrderLine,
  readyToPropose,
  type ClaimStatus,
} from './claims.js';

const line = (id: string, quantity: number, total: bigint, discount = 0n): OrderLine => ({
  orderItemId: id,
  quantity,
  lineTotalMinor: total,
  discountShareMinor: discount,
});
const amounts = (
  lines: OrderLine[],
  requested: [string, number][],
  extra: { commission?: bigint; merchantFunded?: boolean; before?: [string, number][] } = {},
) =>
  claimLineAmounts({
    lines,
    commissionMinor: extra.commission ?? 0n,
    merchantFundedDiscount: extra.merchantFunded ?? false,
    claimedBefore: new Map(extra.before ?? []),
    requested: new Map(requested),
  });

describe('claim amounts (D-074j, D-173)', () => {
  it('is what the customer paid for the units, after discounts, with their commission', () => {
    expect(amounts([line('a', 1, 10_000n)], [['a', 1]], { commission: 1_500n })).toEqual([
      { orderItemId: 'a', quantity: 1, amountMinor: 10_000n, commissionMinor: 1_500n },
    ]);
    // A promo code's share is not returned.
    expect(amounts([line('a', 2, 10_000n, 1_000n)], [['a', 1]])[0]!.amountMinor).toBe(4_500n);
  });

  it('parts of a line add up to the line, whatever the rounding', () => {
    const lines = [line('a', 3, 100n)];
    const parts = [0, 1, 2].map(
      (from) => amounts(lines, [['a', 1]], { before: [['a', from]] })[0]!.amountMinor,
    );
    expect(parts).toEqual([33n, 33n, 34n]);
  });

  it('a whole order is every received unit, none claimed before', () => {
    const lines = [line('a', 2, 100n), line('b', 1, 50n), line('removed', 0, 0n)];
    const all = new Map([
      ['a', 2],
      ['b', 1],
    ]);
    expect(isWholeOrder(lines, new Map(), all)).toBe(true);
    expect(isWholeOrder(lines, new Map(), new Map([['a', 2]]))).toBe(false);
    expect(isWholeOrder(lines, new Map([['b', 1]]), all)).toBe(false);
  });

  const base = {
    goodwill: false,
    goodwillLimitMinor: null,
    ownCourier: false,
    itemsMinor: 10_000n,
    itemsCommissionMinor: 1_500n,
    deliveryFeeMinor: 0n,
    roomMinor: 100_000n,
  };

  it('splits by who is at fault', () => {
    expect(decisionAmounts({ ...base, result: 'STORE_AT_FAULT' })).toEqual({
      amountMinor: 10_000n,
      merchantDebitMinor: 8_500n,
      commissionMinor: 1_500n,
      expenseMinor: 0n,
    });
    expect(
      decisionAmounts({ ...base, result: 'PLATFORM_AT_FAULT', deliveryFeeMinor: 500n }),
    ).toMatchObject({ amountMinor: 10_500n, expenseMinor: 10_500n, merchantDebitMinor: 0n });
    expect(decisionAmounts({ ...base, result: 'NOT_PROVED' })).toMatchObject({ amountMinor: 0n });
  });

  it('gives goodwill only within a limit that was set, never for the store’s own courier', () => {
    const unknown = { ...base, result: 'CAUSE_UNKNOWN' as const };
    expect(decisionAmounts(unknown)).toMatchObject({ amountMinor: 0n });
    expect(decisionAmounts({ ...unknown, goodwill: true })).toBe('GOODWILL_NOT_SET');
    expect(
      decisionAmounts({ ...unknown, goodwill: true, goodwillLimitMinor: 3_000n }),
    ).toMatchObject({ amountMinor: 3_000n, expenseMinor: 3_000n });
    expect(
      decisionAmounts({ ...unknown, goodwill: true, goodwillLimitMinor: 3n, ownCourier: true }),
    ).toBe('GOODWILL_OWN_COURIER');
  });

  const money = fc.bigInt({ min: 0n, max: 10n ** 12n });
  const order = fc.array(
    fc.record({
      quantity: fc.integer({ min: 1, max: 8 }),
      total: money,
      discountBps: fc.integer({ min: 0, max: 10_000 }),
    }),
    { minLength: 1, maxLength: 5 },
  );

  it('property: every sequence of claims returns at most what was paid, per line and in all', () => {
    fc.assert(
      fc.property(
        order,
        money,
        fc.boolean(),
        fc.array(fc.integer({ min: 1, max: 8 }), { minLength: 1, maxLength: 30 }),
        (raw, commission, merchantFunded, steps) => {
          const lines = raw.map((l, i) =>
            line(`${i}`, l.quantity, l.total, (l.total * BigInt(l.discountBps)) / 10_000n),
          );
          const claimed = new Map<string, number>();
          const paid = new Map<string, bigint>();
          const fees = new Map<string, bigint>();
          steps.forEach((step, n) => {
            const target = lines[n % lines.length]!;
            const before = claimed.get(target.orderItemId) ?? 0;
            const take = Math.min(step, target.quantity - before);
            if (take <= 0) return;
            for (const a of claimLineAmounts({
              lines,
              commissionMinor: commission,
              merchantFundedDiscount: merchantFunded,
              claimedBefore: claimed,
              requested: new Map([[target.orderItemId, take]]),
            })) {
              expect(a.amountMinor >= 0n && a.commissionMinor >= 0n).toBe(true);
              expect(a.commissionMinor <= a.amountMinor).toBe(true);
              paid.set(a.orderItemId, (paid.get(a.orderItemId) ?? 0n) + a.amountMinor);
              fees.set(a.orderItemId, (fees.get(a.orderItemId) ?? 0n) + a.commissionMinor);
            }
            claimed.set(target.orderItemId, before + take);
          });
          for (const l of lines) {
            const net = l.lineTotalMinor - l.discountShareMinor;
            const got = paid.get(l.orderItemId) ?? 0n;
            expect(got <= net).toBe(true);
            if (claimed.get(l.orderItemId) === l.quantity) expect(got).toBe(net);
          }
          expect([...fees.values()].reduce((a, b) => a + b, 0n) <= commission).toBe(true);
        },
      ),
      { numRuns: 500 },
    );
  });

  it('property: a decision balances and never exceeds what may still be given back', () => {
    fc.assert(
      fc.property(
        fc.constantFrom(...CLAIM_RESULTS),
        fc.boolean(),
        fc.option(money, { nil: null }),
        fc.boolean(),
        money,
        money,
        money,
        money,
        (result, goodwill, limit, ownCourier, items, commission, fee, room) => {
          const out = decisionAmounts({
            result,
            goodwill,
            goodwillLimitMinor: limit,
            ownCourier,
            itemsMinor: items,
            itemsCommissionMinor: commission < items ? commission : items,
            deliveryFeeMinor: fee,
            roomMinor: room,
          });
          if (typeof out === 'string') return;
          expect(out.merchantDebitMinor + out.commissionMinor + out.expenseMinor).toBe(
            out.amountMinor,
          );
          expect(out.amountMinor <= room).toBe(true);
          expect(out.amountMinor <= items + fee).toBe(true);
          for (const part of Object.values(out)) expect(part >= 0n).toBe(true);
        },
      ),
      { numRuns: 1000 },
    );
  });
});

describe('when a result may be proposed', () => {
  const due = new Date('2026-01-01T12:00:00Z');
  const before = new Date('2026-01-01T11:59:00Z');
  const at = (status: ClaimStatus, now: Date, answered = false) =>
    readyToPropose({ status, answersDueAt: due, now, answered });

  it('waits for both answers or the end of the time to answer', () => {
    expect(at('OPEN', before)).toBe(false);
    expect(at('OPEN', before, true)).toBe(true);
    expect(at('OPEN', due)).toBe(true);
  });

  it('waits for an offered replacement until the offer lapses', () => {
    expect(at('REPLACEMENT_OFFERED', before, true)).toBe(false);
    expect(at('REPLACEMENT_OFFERED', due)).toBe(true);
  });

  it('never for an accepted replacement, an open proposal or a closed claim', () => {
    for (const status of ['REPLACEMENT_ACCEPTED', 'PROPOSED', 'DECIDED', 'REPLACED'] as const) {
      expect(at(status, due, true)).toBe(false);
    }
  });
});
