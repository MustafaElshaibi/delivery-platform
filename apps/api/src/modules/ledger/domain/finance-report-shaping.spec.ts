import {
  type KindRow,
  type PositionRow,
  shapeFinancialPosition,
  shapeIncomeSummary,
  shapeMovements,
} from './finance-report-shaping.js';

const BIG = 9_007_199_254_740_993n; // 2^53 + 1

const kind = (code: string, over: Partial<KindRow> = {}): KindRow => ({
  code,
  ownerType: 'PLATFORM',
  normalSide: code.startsWith('revenue') || code.endsWith('payable') ? 'CREDIT' : 'DEBIT',
  kind: 'test.kind',
  reversal: false,
  openDebit: 0n,
  openCredit: 0n,
  periodDebit: 0n,
  periodCredit: 0n,
  transactionCount: 1,
  ...over,
});
const position = (code: string, over: Partial<PositionRow>): PositionRow => ({
  code,
  ownerType: 'PLATFORM',
  normalSide: 'DEBIT',
  netDebit: 0n,
  debitBalances: 0n,
  creditBalances: 0n,
  ownersWithBalance: 1,
  ...over,
});

describe('finance report shaping', () => {
  it('signs openings and closings on the normal side and omits kinds without period activity', () => {
    const [payable] = shapeMovements([
      kind('merchant_payable', {
        kind: 'earlier',
        openCredit: 500n,
        openDebit: 100n,
        transactionCount: 0,
      }),
      kind('merchant_payable', { kind: 'paid', periodDebit: 700n }),
      kind('merchant_payable', { kind: 'paid', reversal: true, periodCredit: 50n }),
    ]);
    expect(payable).toMatchObject({
      type: 'LIABILITY',
      nameEn: 'Merchant payable',
      openingMinor: '400',
      periodDebitMinor: '700',
      periodCreditMinor: '50',
      closingMinor: '-250',
    });
    expect(payable!.kinds.map((k) => [k.kind, k.reversal])).toEqual([
      ['paid', false],
      ['paid', true],
    ]);
  });

  it('adds revenue on credit, expense on debit, and balances against the other accounts', () => {
    const report = shapeIncomeSummary([
      kind('platform_cash', { periodDebit: BIG }),
      kind('revenue_commission', { periodCredit: BIG + 40n }),
      kind('expense_cash_loss', { periodDebit: 40n }),
    ]);
    expect(report).toMatchObject({
      totalRevenueMinor: (BIG + 40n).toString(),
      totalExpenseMinor: '40',
      operatingResultMinor: BIG.toString(),
      check: { otherAccountsNetDebitMinor: BIG.toString(), balanced: true },
      unclassified: [],
    });
    expect(report.lines.map((l) => l.code)).toEqual(['revenue_commission', 'expense_cash_loss']);
  });

  it('lets a line be negative', () => {
    const report = shapeIncomeSummary([
      kind('revenue_commission', { periodDebit: 10n }),
      kind('platform_cash', { periodCredit: 10n }),
    ]);
    expect(report.lines[0]!.netMinor).toBe('-10');
    expect(report).toMatchObject({ operatingResultMinor: '-10', check: { balanced: true } });
  });

  it('reports a code missing from the catalogue and refuses to call the period balanced', () => {
    const report = shapeIncomeSummary([kind('mystery', { periodDebit: 5n, periodCredit: 5n })]);
    expect(report.unclassified).toEqual([
      { code: 'mystery', periodDebitMinor: '5', periodCreditMinor: '5' },
    ]);
    expect(report.check.balanced).toBe(false);
  });

  it('shows balances on the wrong side as contra and checks the accounting equation', () => {
    const report = shapeFinancialPosition([
      position('merchant_receivable', { netDebit: 70n, debitBalances: 100n, creditBalances: 30n }),
      position('merchant_payable', {
        normalSide: 'CREDIT',
        netDebit: -60n,
        debitBalances: 5n,
        creditBalances: 65n,
      }),
      position('revenue_commission', { normalSide: 'CREDIT', netDebit: -25n }),
      position('expense_cash_loss', { netDebit: 15n }),
    ]);
    expect(report.accounts).toEqual([
      expect.objectContaining({
        code: 'merchant_receivable',
        balanceMinor: '70',
        contraMinor: '30',
      }),
      expect.objectContaining({ code: 'merchant_payable', balanceMinor: '60', contraMinor: '5' }),
    ]);
    expect(report).toMatchObject({
      totalAssetsMinor: '70',
      totalLiabilitiesMinor: '60',
      totalEquityMinor: '0',
      cumulativeResultMinor: '10',
      balanced: true,
      unclassified: [],
    });
  });

  it('is not balanced with an unknown code, even when the figures would add up', () => {
    const report = shapeFinancialPosition([position('mystery', { netDebit: 0n })]);
    expect(report.balanced).toBe(false);
    expect(report.unclassified).toEqual([{ code: 'mystery', netDebitMinor: '0' }]);
  });
});
