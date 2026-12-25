import { allocate, planHandIn, receiptNumberText } from './cash-hand-in.js';

const open = [
  { paymentId: 'a', openMinor: 100n },
  { paymentId: 'b', openMinor: 250n },
  { paymentId: 'c', openMinor: 50n },
];

describe('cash hand-in by order', () => {
  it('covers the chosen orders exactly', () => {
    expect(planHandIn(open, 400n, false)).toEqual([
      { paymentId: 'a', amountMinor: 100n },
      { paymentId: 'b', amountMinor: 250n },
      { paymentId: 'c', amountMinor: 50n },
    ]);
  });

  it('refuses another amount; a partly covered order only when asked, and only the newest', () => {
    for (const [amount, partly] of [
      [399n, false],
      [401n, true],
      [350n, true], // would leave the newest order untouched
      [100n, true],
    ] as const) {
      expect(() => planHandIn(open, amount, partly)).toThrow(/not what is still open/);
    }
    expect(planHandIn(open, 351n, true)).toEqual([
      { paymentId: 'a', amountMinor: 100n },
      { paymentId: 'b', amountMinor: 250n },
      { paymentId: 'c', amountMinor: 1n },
    ]);
  });

  it('splits what was counted from what is short', () => {
    expect(allocate(open, 120n)).toEqual({
      covered: [
        { paymentId: 'a', amountMinor: 100n },
        { paymentId: 'b', amountMinor: 20n },
      ],
      rest: [
        { paymentId: 'b', amountMinor: 230n },
        { paymentId: 'c', amountMinor: 50n },
      ],
    });
    expect(allocate(open, 0n).covered).toEqual([]);
  });

  it('writes receipt numbers with six digits, longer when needed', () => {
    expect(receiptNumberText(123n)).toBe('CR-000123');
    expect(receiptNumberText(12345678n)).toBe('CR-12345678');
  });
});
