import { describe, expect, it } from 'vitest';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import {
  debtNotice,
  payableDate,
  payoutWording,
  position,
  signedMoney,
  stillPayable,
  stillPayableFor,
} from '../../src/lib/settlements';

describe('statement helpers (T-WEB-005)', () => {
  it('formats signed amounts without floating point', () => {
    expect(signedMoney('150050', 2, 'YER')).toBe('1,500.50 YER');
    expect(signedMoney('-98210', 2, 'YER')).toBe('-982.10 YER');
    expect(signedMoney('1234567', 3, 'OMR')).toBe('1,234.567 OMR');
    expect(signedMoney('9007199254740993', 0, 'JPY')).toBe('9,007,199,254,740,993 JPY');
  });
  it('says who owes whom in words', () => {
    expect(position('233207')).toEqual({ kind: 'platformOwes', absolute: '233207' });
    expect(position('-500')).toEqual({ kind: 'merchantOwes', absolute: '500' });
    expect(position('0').kind).toBe('even');
  });
  it('still payable is payable minus paid, never negative', () => {
    expect(stillPayable('233207', '150000')).toBe('83207');
    expect(stillPayable('100', '100')).toBe('0');
    expect(stillPayable('100', '300')).toBe('0');
  });
  it('a carried-forward statement owes nothing itself (its balance moved on)', () => {
    expect(stillPayableFor('CARRIED_FORWARD', '233207', '0')).toBeNull();
    expect(stillPayableFor('PARTIALLY_PAID', '233207', '150000')).toBe('83207');
    expect(ar.settlements.carriedNote).not.toBe('');
    expect(en.settlements.carriedNote).not.toBe('');
  });
  it('an unknown payout reads as being confirmed, never as failed or paid', () => {
    expect(payoutWording('UNKNOWN')).toBe('beingConfirmed');
    expect(payoutWording('SUCCEEDED')).toBe('paid');
    expect(payoutWording('RETURNED')).toBe('returned');
    expect(payoutWording('PROCESSING')).toBe('sent');
  });
  it('Arabic has every wording English has', () => {
    expect(Object.keys(ar.settlements.payoutWording).sort()).toEqual(
      Object.keys(en.settlements.payoutWording).sort(),
    );
    expect(Object.keys(ar.settlements.statusNames).sort()).toEqual(
      Object.keys(en.settlements.statusNames).sort(),
    );
  });
  it('says the earliest date of a payment, never a promise (D-074l)', () => {
    // Local midnight in Aden (UTC+3) of 14 January.
    expect(payableDate('2035-01-13T21:00:00.000Z', 'en-GB')).toBe('14 Jan');
    expect(payableDate('2035-01-14T05:00:00.000Z', 'en-GB')).toBe('14 Jan');
    expect(en.settlements.payableFrom('14 Jan')).toBe('Payment from 14 Jan at the earliest');
    expect(ar.settlements.payableFrom('14')).toContain('على أقرب تقدير');
  });
});

describe('the store debt notice (D-074)', () => {
  const view = (state: string | null, usesOwnCouriers = true, orderingLimited = false) => ({
    usesOwnCouriers,
    orderingLimited,
    account: state === null ? null : { state },
  });
  it('warns, then asks to pay; staff only learn that ordering is limited', () => {
    expect(debtNotice(view('OK'))).toBeNull();
    expect(debtNotice(view('NO_LIMIT'))).toBeNull();
    expect(debtNotice(view('WARNING'))).toBe('warning');
    expect(debtNotice(view('OVER'))).toBe('over');
    expect(debtNotice(view('OVER', false))).toBeNull();
    expect(debtNotice(view(null, true, true))).toBe('limited');
    expect(debtNotice(view(null))).toBeNull();
    expect(en.settlements.debtOver).toBe(
      'Pay Wassel to receive orders with your own couriers again.',
    );
    expect(ar.settlements.orderingLimited).not.toBe('');
  });
});
