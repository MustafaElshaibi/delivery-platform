import {
  type CashDeliveredInput,
  type CashLine,
  cashDeliveredLines,
  handoverLines,
  payoutAccruedLines,
} from './cash-postings.js';

const M = 'merchant-1';
const K1 = 'courier-1';

/** The worked example of payments-and-settlements.md §4 (fixture values, not prices). */
const example: CashDeliveredInput = {
  deliveryMode: 'PLATFORM_ONLY',
  merchantId: M,
  courierId: K1,
  commissionBaseMinor: 244950n,
  commissionMinor: 36743n,
  platformDiscountMinor: 15000n,
  deliveryFeeMinor: 80000n,
  serviceFeeMinor: 0n,
  taxMinor: 0n,
  exactPayableMinor: 309950n,
  cashRoundingMinor: 50n,
  payableMinor: 310000n,
  collectedMinor: 310000n,
};

const amounts = (lines: CashLine[]) =>
  Object.fromEntries(
    lines.map((l) => [`${l.side === 'DEBIT' ? 'Dr' : 'Cr'} ${l.code}`, l.amountMinor]),
  );
const balanced = (lines: CashLine[]) => {
  const dr = lines.filter((l) => l.side === 'DEBIT').reduce((s, l) => s + l.amountMinor, 0n);
  const cr = lines.filter((l) => l.side === 'CREDIT').reduce((s, l) => s + l.amountMinor, 0n);
  return dr === cr;
};

describe('cash postings at delivery (T-PAY-CASH-003, §4.1)', () => {
  it('the documented example: 325000 = 325000', () => {
    const lines = cashDeliveredLines(example);
    expect(amounts(lines)).toEqual({
      'Dr courier_cash_in_hand': 310000n,
      'Dr expense_platform_discount': 15000n,
      'Cr merchant_payable': 208207n,
      'Cr revenue_commission': 36743n,
      'Cr revenue_delivery_fee': 80000n,
      'Cr cash_rounding_result': 50n,
    });
    expect(balanced(lines)).toBe(true);
    expect(lines.find((l) => l.code === 'merchant_payable')?.ownerId).toBe(M);
    expect(lines.find((l) => l.code === 'courier_cash_in_hand')?.ownerId).toBe(K1);
  });

  it('a rounding loss is a debit; zero amounts are left out', () => {
    const loss = {
      ...example,
      platformDiscountMinor: 0n,
      exactPayableMinor: 309940n,
      commissionBaseMinor: 229940n,
      cashRoundingMinor: -40n,
      payableMinor: 309900n,
      collectedMinor: 309900n,
    };
    const lines = cashDeliveredLines(loss);
    expect(amounts(lines)['Dr cash_rounding_result']).toBe(40n);
    expect(lines.some((l) => l.code === 'expense_platform_discount')).toBe(false);
    expect(balanced(lines)).toBe(true);
  });

  it('short collection: the courier holds what was kept, the rest is in suspense (§4.5)', () => {
    const lines = cashDeliveredLines({ ...example, collectedMinor: 300000n });
    expect(amounts(lines)['Dr courier_cash_in_hand']).toBe(300000n);
    expect(amounts(lines)['Dr cash_collection_suspense']).toBe(10000n);
    expect(balanced(lines)).toBe(true);
  });

  it('overpayment kept: the extra is held for a refund, never revenue', () => {
    const lines = cashDeliveredLines({ ...example, collectedMinor: 320000n });
    expect(amounts(lines)['Dr courier_cash_in_hand']).toBe(320000n);
    expect(amounts(lines)['Cr cash_overpayment_suspense']).toBe(10000n);
    expect(balanced(lines)).toBe(true);
  });

  it('nothing collected: the whole amount is in suspense', () => {
    const lines = cashDeliveredLines({ ...example, collectedMinor: 0n });
    expect(lines.some((l) => l.code === 'courier_cash_in_hand')).toBe(false);
    expect(amounts(lines)['Dr cash_collection_suspense']).toBe(310000n);
    expect(balanced(lines)).toBe(true);
  });

  it('fails closed outside the approved rules', () => {
    expect(() => cashDeliveredLines({ ...example, deliveryMode: 'STORE_ONLY' })).toThrow(
      expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' }),
    );
    expect(() =>
      cashDeliveredLines({ ...example, serviceFeeMinor: 100n, exactPayableMinor: 310050n }),
    ).toThrow(expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' }));
    expect(() => cashDeliveredLines({ ...example, payableMinor: 310100n })).toThrow(
      expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' }),
    );
    expect(() => cashDeliveredLines({ ...example, commissionMinor: 300000n })).toThrow(
      expect.objectContaining({ code: 'CASH_POSTING_UNSUPPORTED' }),
    );
  });
});

describe('courier pay and handovers', () => {
  it('pay accrues to the courier; zero pay posts nothing', () => {
    expect(amounts(payoutAccruedLines(K1, 60000n))).toEqual({
      'Dr expense_courier_cost': 60000n,
      'Cr courier_payable': 60000n,
    });
    expect(payoutAccruedLines(K1, 0n)).toEqual([]);
  });

  it('a handover moves cash from the courier to the platform', () => {
    expect(amounts(handoverLines(K1, 5000n))).toEqual({
      'Dr platform_cash': 5000n,
      'Cr courier_cash_in_hand': 5000n,
    });
  });
});
