import { openOverpaymentMinor, payableFor } from './cash-refunds.js';

describe('cash refund rules (D-043)', () => {
  it('rounds a cash handover UP to the market increment', () => {
    expect(payableFor('CASH_HANDOVER', 9950n, 100n)).toEqual({
      paidMinor: 10000n,
      roundingMinor: 50n,
      incrementMinor: 100n,
    });
    expect(payableFor('CASH_HANDOVER', 9901n, 100n).paidMinor).toBe(10000n);
    expect(payableFor('CASH_HANDOVER', 1n, 500n)).toMatchObject({ paidMinor: 500n });
  });

  it('leaves an exact multiple unchanged', () => {
    expect(payableFor('CASH_HANDOVER', 10000n, 100n)).toMatchObject({
      paidMinor: 10000n,
      roundingMinor: 0n,
    });
  });

  it('pays a bank transfer exactly', () => {
    expect(payableFor('BANK_TRANSFER', 9950n, 100n)).toEqual({
      paidMinor: 9950n,
      roundingMinor: 0n,
      incrementMinor: 1n,
    });
  });

  it('never leaves more overpayment than was kept', () => {
    expect(openOverpaymentMinor(320000n, 310000n, 0n)).toBe(10000n);
    expect(openOverpaymentMinor(320000n, 310000n, 6000n)).toBe(4000n);
    expect(openOverpaymentMinor(320000n, 310000n, 12000n)).toBe(0n);
    expect(openOverpaymentMinor(300000n, 310000n, 0n)).toBe(0n);
  });
});
