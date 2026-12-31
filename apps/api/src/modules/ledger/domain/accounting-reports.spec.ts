import { ACCOUNT_CATALOGUE } from './account-catalogue.js';
import { csvCell, formatMinor, trialBalanceTotals } from './report-format.js';

describe('accounting catalogue and report arithmetic', () => {
  it('covers the session 28 chart and preserves cash account directions', () => {
    expect(Object.keys(ACCOUNT_CATALOGUE)).toEqual(
      expect.arrayContaining([
        'platform_cash',
        'bank_clearing',
        'courier_cash_in_hand',
        'merchant_payable',
        'merchant_receivable',
        'courier_payable',
        'courier_receivable',
        'revenue_commission',
        'revenue_delivery_fee',
        'expense_courier_cost',
        'expense_platform_discount',
        'refunds_payable',
        'payment_provider_clearing',
        'cash_collection_suspense',
        'cash_remittance_suspense',
        'cash_overpayment_suspense',
        'expense_courier_compensation',
        'expense_merchant_compensation',
        'cash_rounding_result',
        'expense_processing_fees',
        'expense_customer_refunds',
      ]),
    );
    for (const account of Object.values(ACCOUNT_CATALOGUE)) {
      expect(account.normalSide).toBe(
        ['ASSET', 'EXPENSE'].includes(account.type) ? 'DEBIT' : 'CREDIT',
      );
      expect(account.nameEn).toBeTruthy();
      expect(account.nameAr).toBeTruthy();
    }
  });

  it('escapes CSV formulas, quotes and line breaks', () => {
    for (const prefix of ['=', '+', '-', '@', '\t', '\r']) {
      expect(csvCell(prefix + 'cmd')).toBe(`"'${prefix}cmd"`);
    }
    expect(csvCell('-123.45')).toBe('"-123.45"');
    expect(csvCell('-1+cmd')).toBe('"\'-1+cmd"');
    expect(csvCell('a,"b\nc')).toBe('"a,""b\nc"');
  });

  it('formats integer minor units with currency exponents', () => {
    expect(formatMinor(12345n, 0)).toBe('12345');
    expect(formatMinor(-12345n, 2)).toBe('-123.45');
    expect(formatMinor(5n, 3)).toBe('0.005');
  });

  it('balances totals with bigint arithmetic', () => {
    expect(
      trialBalanceTotals([
        { debitMinor: 10n, creditMinor: 0n },
        { debitMinor: 0n, creditMinor: 10n },
      ]),
    ).toEqual({ debitMinor: 10n, creditMinor: 10n, balanced: true });
    expect(trialBalanceTotals([{ debitMinor: 1n, creditMinor: 0n }]).balanced).toBe(false);
  });
});
