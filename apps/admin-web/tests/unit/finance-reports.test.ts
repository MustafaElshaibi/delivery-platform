import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import {
  ACCOUNT_GROUPS,
  dayEnd,
  dayStart,
  drillDown,
  financeCsvHref,
  groupAccounts,
  ledgerCsvHref,
  ledgerQuestion,
  ledgerReportSearch,
  monthStart,
  todayUtc,
} from '../../src/lib/finance-reports';

const MARKET = '01900000-0000-7000-8000-000000000001';
const period = { marketId: MARKET, from: '2026-03-01', to: '2026-03-31' };

describe('finance report days (UTC)', () => {
  it('takes today and the month from the UTC clock, with both ends inclusive', () => {
    const lateOnTheLastDay = new Date('2026-03-31T23:30:00.000Z');
    expect(todayUtc(lateOnTheLastDay)).toBe('2026-03-31');
    expect(monthStart('2026-03-31')).toBe('2026-03-01');
    expect(dayStart('2026-03-01')).toBe('2026-03-01T00:00:00.000Z');
    expect(dayEnd('2026-03-31')).toBe('2026-03-31T23:59:59.999Z');
  });
});

describe('overview cards', () => {
  it('puts every account on exactly one card, unknown codes included', () => {
    const codes = [
      'revenue_commission',
      'merchant_payable',
      'platform_cash',
      'courier_cash_in_hand',
      'cash_overpayment_suspense',
      'mystery',
    ];
    const groups = groupAccounts(codes.map((code) => ({ code })));
    expect(groups.cash.map((a) => a.code)).toEqual(['platform_cash']);
    expect(groups.owedByPlatform.map((a) => a.code)).toEqual(['merchant_payable']);
    expect(groups.owedToPlatform.map((a) => a.code)).toEqual(['courier_cash_in_hand']);
    expect(groups.suspense.map((a) => a.code)).toEqual(['cash_overpayment_suspense']);
    expect(groups.other.map((a) => a.code)).toEqual(['revenue_commission', 'mystery']);
    expect(Object.values(groups).flat()).toHaveLength(codes.length);
  });

  it('every grouped code appears once', () => {
    const all = Object.values(ACCOUNT_GROUPS).flat();
    expect(new Set(all).size).toBe(all.length);
  });
});

describe('drill-down links', () => {
  it('opens the account statement for a platform account', () => {
    expect(drillDown({ code: 'bank_clearing', ownerType: 'PLATFORM' }, period)).toEqual({
      report: 'account',
      marketId: MARKET,
      from: '2026-03-01',
      to: '2026-03-31',
      code: 'bank_clearing',
    });
  });

  it.each([
    ['courier_cash_in_hand', 'COURIER', 'custody'],
    ['merchant_receivable', 'MERCHANT', 'receivables'],
    ['courier_payable', 'COURIER', 'payables'],
    ['refunds_payable', 'CUSTOMER', 'payables'],
  ])('opens the balances by owner for %s', (code, ownerType, report) => {
    expect(drillDown({ code, ownerType }, period)).toEqual({
      report,
      marketId: MARKET,
      to: '2026-03-31',
      ownerType,
    });
  });

  it('gives no link for a party code no report lists', () => {
    expect(drillDown({ code: 'mystery', ownerType: 'MERCHANT' }, period)).toBeNull();
  });

  it('drops invalid URL parameters instead of passing them on', () => {
    expect(
      ledgerReportSearch.parse({
        report: 'account',
        marketId: 'nope',
        from: '2026-13-40',
        to: '2026-03-31',
        code: 'BAD CODE',
        ownerType: 'PLATFORM',
      }),
    ).toEqual({ report: 'account', to: '2026-03-31' });
  });

  it('builds the CSV link with the period', () => {
    expect(financeCsvHref('payouts', { marketId: MARKET, from: 'a', to: 'b' })).toBe(
      `/api/finance-reports/csv?report=payouts&marketId=${MARKET}&from=a&to=b`,
    );
  });
});

describe('what the ledger pages ask (T-SETTLEMENT-010)', () => {
  const chosen = { ...period };

  it('asks nothing until everything it needs is chosen', () => {
    const none = { report: 'account' as const, from: '2026-03-01', to: '2026-03-31' };
    expect(ledgerQuestion(none, undefined)).toBeNull();
    expect(ledgerQuestion({ ...chosen, report: 'account' }, undefined)).toBeNull();
    const owned = { ...chosen, report: 'account' as const, code: 'merchant_payable' };
    expect(ledgerQuestion(owned, 'MERCHANT')).toBeNull();
    expect(ledgerQuestion({ ...owned, ownerId: MARKET }, 'MERCHANT')).toMatchObject({
      report: 'account-statement',
      ownerType: 'MERCHANT',
      ownerId: MARKET,
      to: '2026-03-31T23:59:59.999Z',
    });
    expect(ledgerQuestion({ ...chosen, report: 'courier' }, undefined)).toBeNull();
    expect(ledgerQuestion({ ...chosen, report: 'trial' }, undefined)).toEqual({
      report: 'trial-balance',
      marketId: MARKET,
      asOf: '2026-03-31T23:59:59.999Z',
    });
  });

  it('downloads the same days as CSV', () => {
    const general = ledgerQuestion({ ...chosen, report: 'general' }, undefined)!;
    const href = new URL(ledgerCsvHref('general', general, 'YER')!, 'http://x');
    expect(href.pathname).toBe('/api/accounting/csv');
    // That download ends before `to`: the last day is still in it.
    expect(href.searchParams.get('to')).toBe('2026-04-01T00:00:00.000Z');
    const payables = ledgerQuestion({ ...chosen, report: 'payables', zero: true }, undefined)!;
    expect(ledgerCsvHref('payables', payables, 'YER')).toContain('report=payables');
    expect(ledgerCsvHref('payables', payables, 'YER')).toContain('includeZero=true');
  });
});

describe('finance report texts', () => {
  it('names every check, result and ledger kind in both languages', () => {
    for (const texts of [en, ar]) {
      expect(Object.keys(texts.finance.reports.checkName).sort()).toEqual(
        ['COLLECTION', 'FEE', 'RETURNED', 'SETTLED'].sort(),
      );
      expect(Object.keys(texts.finance.reports.resultName).sort()).toEqual(
        ['AMOUNT_DIFFERS', 'NO_POSTING', 'NO_RECORD'].sort(),
      );
      expect(texts.finance.ledgerKind['payout.settled']).toBeTruthy();
      expect(texts.finance.caseKind['RETURN_REPORTED']).toBeTruthy();
    }
  });
});
