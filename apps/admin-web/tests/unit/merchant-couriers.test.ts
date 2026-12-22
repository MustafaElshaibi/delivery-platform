import { describe, expect, it } from 'vitest';
import { describeError } from '../../src/i18n/i18n';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { canGiveToPlatform, pickerFits } from '../../src/lib/delivery-leg';

const searching = { mode: 'STORE_FIRST_THEN_PLATFORM', leg: 'STORE', status: 'SEARCHING' };

describe('delivery legs (T-DELIVERY-011)', () => {
  it('offers the platform only for a STORE_FIRST delivery still searching on the store leg', () => {
    expect(canGiveToPlatform(searching)).toBe(true);
    for (const other of [
      { ...searching, mode: 'STORE_ONLY' },
      { ...searching, mode: 'PLATFORM_ONLY', leg: 'PLATFORM' },
      { ...searching, leg: 'PLATFORM' },
      { ...searching, status: 'PENDING' },
      { ...searching, status: 'ASSIGNED' },
      { ...searching, status: 'DELIVERED' },
    ]) {
      expect(canGiveToPlatform(other), JSON.stringify(other)).toBe(false);
    }
  });

  it('explains which couriers the picker lists', () => {
    expect(pickerFits(searching)).toBe('STORE_FIRST');
    expect(pickerFits({ mode: 'STORE_ONLY', leg: 'STORE' })).toBe('STORE_ONLY');
    expect(pickerFits({ mode: 'STORE_FIRST_THEN_PLATFORM', leg: 'PLATFORM' })).toBe('PLATFORM');
    expect(pickerFits({ mode: 'PLATFORM_ONLY', leg: 'PLATFORM' })).toBe('PLATFORM');
  });

  it('names legs, kinds and custody in both languages', () => {
    expect(en.merchantCouriers.leg.STORE).toBe('Store courier');
    expect(en.merchantCouriers.leg.PLATFORM).toBe('Platform courier');
    for (const t of [en, ar]) {
      for (const code of ['STORE', 'PLATFORM']) expect(t.merchantCouriers.leg[code]).toBeTruthy();
      for (const code of ['PLATFORM', 'MERCHANT']) {
        expect(t.merchantCouriers.kind[code]).toBeTruthy();
        expect(t.merchantCouriers.custody[code]).toBeTruthy();
      }
    }
  });

  it('refusals of the new actions are explained in both languages', () => {
    for (const code of [
      'CASH_HELD_BY_MERCHANT',
      'RESOLUTION_NOT_ALLOWED',
      'MERCHANT_COURIER_NOT_PAID_BY_PLATFORM',
      'DELIVERY_NOT_ON_STORE_LEG',
      'DELIVERY_VERSION_CONFLICT',
      'COURIER_EMPLOYMENT_ENDED',
    ]) {
      expect(describeError(en, 'en', { code, message: 'raw' })).not.toBe('raw');
      expect(describeError(ar, 'ar', { code, message: 'raw' })).not.toBe(
        ar.common.unexpected(code),
      );
    }
  });
});
