import { describe, expect, it } from 'vitest';
import {
  amountToMinor,
  buildBody,
  debtStateIcon,
  exponentMap,
  isWaiting,
  marketExponents,
  moneyText,
  needsInput,
  payableDate,
  payableLeft,
  payoutActions,
  receivableLeft,
  sameActor,
  statementActions,
} from '../../src/lib/finance';
import { financeAr } from '../../src/i18n/finance.ar';
import { financeEn } from '../../src/i18n/finance.en';
import { toMinor } from '../../src/lib/money';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';

describe('money in the finance pages', () => {
  it('formats with the currency digits and never as a float', () => {
    expect(moneyText('1234567', 'YER', 2)).toBe('12,345.67 YER');
    expect(moneyText('1234567', 'OMR', 3)).toBe('1,234.567 OMR');
    expect(moneyText('1234567', 'JPY', 0)).toBe('1,234,567 JPY');
    expect(moneyText('9007199254740993', 'YER', 2)).toBe('90,071,992,547,409.93 YER');
    expect(moneyText('-50', 'YER', 2)).toBe('-0.50 YER');
  });
  it('takes the digits from the markets data, so any configured currency works', () => {
    const digits = exponentMap([
      { currencyCode: 'QAR', currencyExponent: 2 },
      { currencyCode: 'KWD', currencyExponent: 3 },
    ]);
    expect(moneyText('12345', 'QAR', digits.get('QAR'))).toBe('123.45 QAR');
    expect(moneyText('12345', 'KWD', digits.get('KWD'))).toBe('12.345 KWD');
  });
  it('reads the digits from the market list; a market without them adds nothing', () => {
    const digits = marketExponents([
      { currency: 'YER', currencyExponent: 2 },
      { currency: 'KWD', currencyExponent: 3 },
      { currency: 'JPY', currencyExponent: 0 },
      { currency: 'XXX', currencyExponent: null },
      { currency: null, currencyExponent: null },
      {}, // an API that does not send them yet
    ]);
    expect([...digits]).toEqual([
      ['YER', 2],
      ['KWD', 3],
      ['JPY', 0],
    ]);
  });
  it('shows raw minor units when the digits are unknown instead of guessing', () => {
    expect(moneyText('500', 'XXX', undefined)).toBe('500 XXX (minor units)');
    expect(moneyText('500', 'XXX', null)).toBe('500 XXX (minor units)');
  });
  it('typed amounts convert exactly for 0, 2 and 3 digits', () => {
    expect(toMinor('12.50', 2)).toBe('1250');
    expect(toMinor('12.5', 3)).toBe('12500');
    expect(toMinor('12', 0)).toBe('12');
    expect(toMinor('12.5', 0)).toBeNull();
    expect(toMinor('0.001', 2)).toBeNull();
  });
  it('outstanding amounts use exact integers and never go negative', () => {
    expect(payableLeft({ payableMinor: '1000', reservedMinor: '300', paidMinor: '200' })).toBe(
      500n,
    );
    expect(payableLeft({ payableMinor: '100', reservedMinor: '300', paidMinor: '0' })).toBe(0n);
    expect(receivableLeft({ receivableMinor: '90071992547409930', collectedMinor: '1' })).toBe(
      90071992547409929n,
    );
  });
});

describe('four eyes', () => {
  it('blocks the first person from the second step only', () => {
    expect(sameActor('u1', 'u1')).toBe(true);
    expect(sameActor('u1', 'u2')).toBe(false);
    expect(sameActor('u1', null)).toBe(false);
    expect(sameActor('u1', undefined)).toBe(false);
  });
  it('names the first actor of each pair', () => {
    const approve = payoutActions('PREPARED', 'BANK_TRANSFER').find(
      (a) => a.action === 'payout.approve',
    );
    expect(approve?.firstActor).toBe('preparedBy');
    const confirm = payoutActions('PROCESSING', 'BANK_TRANSFER').find(
      (a) => a.action === 'payout.confirm',
    );
    expect(confirm?.firstActor).toBe('executedBy');
    const st = statementActions('PENDING_APPROVAL', { payableLeft: false, receivableLeft: false });
    expect(st.find((a) => a.action === 'statement.approve')?.firstActor).toBe('submittedBy');
  });
  it('every four-eyes action has a note in both languages', () => {
    const actions = [
      ...['PREPARED', 'APPROVED', 'PROCESSING', 'UNKNOWN', 'SUCCEEDED'].flatMap((s) =>
        ['BANK_TRANSFER', 'PROVIDER'].flatMap((m) => payoutActions(s, m)),
      ),
      ...statementActions('PENDING_APPROVAL', { payableLeft: false, receivableLeft: false }),
    ].filter((a) => a.firstActor);
    expect(actions.length).toBeGreaterThan(0);
    for (const a of actions) {
      expect(en.finance.fourEyes[a.action], a.action).toBeTruthy();
      expect(ar.finance.fourEyes[a.action], a.action).toBeTruthy();
    }
  });
});

describe('actions per status', () => {
  const names = (status: string, method = 'BANK_TRANSFER') =>
    payoutActions(status, method).map((a) => a.action);
  it('PREPARED: approve, reject, cancel', () => {
    expect(names('PREPARED')).toEqual(['payout.approve', 'payout.reject', 'payout.cancel']);
  });
  it('APPROVED: record sent for manual, execute for provider', () => {
    expect(names('APPROVED')).toEqual(['payout.markSent', 'payout.cancel']);
    expect(names('APPROVED', 'PROVIDER')).toEqual(['payout.execute', 'payout.cancel']);
    expect(payoutActions('APPROVED', 'CASH')[1]?.alsoPermission).toBe('payouts.approve');
  });
  it('PROCESSING manual: confirm, fail or unknown; provider: recheck', () => {
    expect(names('PROCESSING')).toEqual([
      'payout.confirm',
      'payout.reportFailed',
      'payout.reportUnknown',
    ]);
    expect(names('PROCESSING', 'PROVIDER')).toEqual(['payout.recheck', 'payout.cancelUnsent']);
  });
  it('UNKNOWN never offers report-unknown again; provider adds not-found', () => {
    expect(names('UNKNOWN')).toEqual(['payout.confirm', 'payout.reportFailed']);
    expect(names('UNKNOWN', 'PROVIDER')).toEqual([
      'payout.recheck',
      'payout.notFoundPropose',
      'payout.notFoundApprove',
    ]);
  });
  it('SUCCEEDED: fee and return, but not for cash', () => {
    expect(names('SUCCEEDED')).toEqual(['payout.fee', 'payout.returnPropose']);
    expect(names('SUCCEEDED', 'CASH')).toEqual([]);
  });
  it('closed payouts offer nothing', () => {
    for (const s of ['FAILED', 'CANCELLED', 'REJECTED', 'EXPIRED', 'RETURNED']) {
      expect(names(s)).toEqual([]);
    }
  });
  it('statements: draft, pending, approved with amounts left', () => {
    const none = { payableLeft: false, receivableLeft: false };
    expect(statementActions('DRAFT', none).map((a) => a.action)).toEqual([
      'statement.submit',
      'statement.void',
    ]);
    expect(
      statementActions('APPROVED', { payableLeft: true, receivableLeft: false }).map(
        (a) => a.action,
      ),
    ).toEqual(['payout.prepare']);
    expect(
      statementActions('APPROVED', { payableLeft: false, receivableLeft: true }).map(
        (a) => a.action,
      ),
    ).toEqual(['collection.record']);
    expect(statementActions('PAID', { payableLeft: true, receivableLeft: true })).toEqual([]);
    expect(statementActions('VOIDED', none)).toEqual([]);
  });
});

describe('request bodies', () => {
  it('statement approve sends the version and hash it was shown', () => {
    expect(buildBody('statement.approve', { version: 3, contentHash: 'abc' }, {})).toEqual({
      expectedVersion: 3,
      expectedHash: 'abc',
    });
  });
  it('payout approve uses the approval hash; reject sends a reason without a hash', () => {
    expect(buildBody('payout.approve', { version: 1, approvalHash: 'h' }, {})).toEqual({
      expectedVersion: 1,
      expectedHash: 'h',
    });
    expect(
      buildBody('payout.reject', { version: 1, approvalHash: 'h' }, { reason: ' no ' }),
    ).toEqual({
      expectedVersion: 1,
      reason: 'no',
    });
  });
  it('mark-sent, confirm and fee carry their references', () => {
    expect(buildBody('payout.markSent', { version: 2 }, { reference: 'TR-1' })).toEqual({
      expectedVersion: 2,
      externalReference: 'TR-1',
    });
    expect(buildBody('payout.confirm', { version: 3 }, { reference: 'LINE-9' })).toEqual({
      expectedVersion: 3,
      evidenceReference: 'LINE-9',
    });
    expect(buildBody('payout.fee', { version: 4 }, { reference: 'F1', feeMinor: '250' })).toEqual({
      expectedVersion: 4,
      reference: 'F1',
      feeMinor: '250',
    });
  });
  it('destination and collection steps send no version', () => {
    expect(buildBody('destination.verify', { version: 9 }, {})).toEqual({});
    expect(buildBody('collection.confirm', { version: 9 }, {})).toEqual({});
    expect(needsInput('destination.reject').reason).toBe(true);
    expect(needsInput('payout.confirm').reference).toBe(true);
    expect(needsInput('payout.fee').fee).toBe(true);
  });
});

describe('evidence files', () => {
  it('a returned-payout proposal carries its evidence file id; other actions never do', () => {
    const row = { id: 'p1', version: 3 };
    expect(
      buildBody('payout.returnPropose', row, { reference: 'LINE-1', evidenceFileId: 'f1' }),
    ).toEqual({ expectedVersion: 3, evidenceReference: 'LINE-1', evidenceFileId: 'f1' });
    expect(buildBody('payout.confirm', row, { reference: 'LINE-1', evidenceFileId: 'f1' })).toEqual(
      { expectedVersion: 3, evidenceReference: 'LINE-1' },
    );
  });
});

describe('typed amounts never guess the currency digits', () => {
  it('uses the exponent given: 3 digits for KWD, 0 for JPY, 2 for YER', () => {
    expect(amountToMinor('1.5', 3)).toBe('1500');
    expect(amountToMinor('150', 0)).toBe('150');
    expect(amountToMinor('12.50', 2)).toBe('1250');
  });
  it('refuses an unknown exponent, zero, and too many decimals', () => {
    expect(amountToMinor('1.5', undefined)).toBeNull();
    expect(amountToMinor('1.5', null)).toBeNull();
    expect(amountToMinor('0', 2)).toBeNull();
    expect(amountToMinor('1.5', 0)).toBeNull();
    expect(amountToMinor('0.0001', 3)).toBeNull();
  });
  it('labels amounts without a known currency as minor units', () => {
    expect(moneyText('40000', '', null)).toBe('40000 (minor units)');
  });
});

describe('the waiting time before a statement is paid (D-074l)', () => {
  it('names the local date and knows while it is still running', () => {
    expect(payableDate('2035-01-13T21:00:00.000Z', 'en-GB')).toBe('14 Jan');
    const from = '2035-01-13T21:00:00.000Z';
    expect(isWaiting(from, Date.parse(from) - 1)).toBe(true);
    expect(isWaiting(from, Date.parse(from))).toBe(false);
    expect(isWaiting(null, 0)).toBe(false);
    expect(financeEn.statements.payableFrom('14 Jan')).toBe('Can be paid from 14 Jan');
    expect(financeAr.statements.payableFrom('14')).toContain('14');
    expect(financeAr.payouts.waiting('14')).toContain('14');
  });
});

describe('stores that owe the platform (D-074)', () => {
  it('says every state in both languages, with an icon beside the text', () => {
    for (const state of ['NO_LIMIT', 'OK', 'WARNING', 'OVER']) {
      expect(financeEn.storeDebts.states[state]).toBeTruthy();
      expect(financeAr.storeDebts.states[state]).toBeTruthy();
    }
    expect(['OVER', 'WARNING', 'OK', 'NO_LIMIT'].map(debtStateIcon)).toEqual([
      'alert',
      'alert',
      'check',
      'info',
    ]);
    expect(financeEn.storeDebts.shown(100, 130)).toBe('Showing the 100 largest of 130 stores.');
  });
});
