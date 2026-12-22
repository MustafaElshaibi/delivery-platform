import { describe, expect, it } from 'vitest';
import { en } from '../../src/i18n/messages.en';
import { ar } from '../../src/i18n/messages.ar';
import { describeError } from '../../src/i18n/i18n';
import { branchList, canEnd, courierState, parsePhone, stateTone } from '../../src/lib/couriers';

describe('merchant couriers: phone entry', () => {
  it('accepts E.164, with spaces, Arabic digits and a leading 00', () => {
    expect(parsePhone('+967771234567')).toBe('+967771234567');
    expect(parsePhone(' +967 77-123 (4567) ')).toBe('+967771234567');
    expect(parsePhone('00967771234567')).toBe('+967771234567');
    expect(parsePhone('\u200e+٩٦٧٧٧١٢٣٤٥٦٧')).toBe('+967771234567');
  });

  it('refuses national numbers, letters and numbers too short or too long', () => {
    for (const bad of [
      '',
      '0771234567',
      '771234567',
      '+0771234567',
      '+96777',
      'abc',
      '+967x7712',
    ]) {
      expect(parsePhone(bad), bad).toBeNull();
    }
    expect(parsePhone('+1234567890123456')).toBeNull();
  });
});

describe('merchant couriers: state and branches', () => {
  it('an ended employment reads as ended and cannot be ended again', () => {
    const ended = { status: 'SUSPENDED', employmentEndedAt: '2026-12-01T10:00:00.000Z' };
    expect(courierState(ended)).toBe('ENDED');
    expect(canEnd(ended)).toBe(false);
    expect(stateTone('ENDED')).toBe('slate');
  });

  it('applied, approved and suspended employments can be ended; a rejected one cannot', () => {
    for (const status of ['APPLIED', 'APPROVED', 'SUSPENDED']) {
      expect(canEnd({ status, employmentEndedAt: null }), status).toBe(true);
    }
    expect(canEnd({ status: 'REJECTED', employmentEndedAt: null })).toBe(false);
  });

  it('every state, nomination status and vehicle has words in both languages', () => {
    for (const t of [en, ar]) {
      for (const s of ['APPLIED', 'APPROVED', 'REJECTED', 'SUSPENDED', 'ENDED']) {
        expect(t.couriers.state[s]).toBeTruthy();
      }
      for (const s of ['PENDING', 'ACCEPTED', 'DECLINED', 'REVOKED', 'EXPIRED']) {
        expect(t.couriers.nominationStatus[s]).toBeTruthy();
      }
      for (const v of ['MOTORCYCLE', 'CAR', 'BICYCLE', 'ON_FOOT']) {
        expect(t.couriers.vehicles[v]).toBeTruthy();
      }
      for (const r of ['STORE_LEG_TIMEOUT', 'STORE_LEG_DECLINED', 'NO_STORE_COURIER', 'STAFF']) {
        expect(t.settlements.feeReason[r]).toBeTruthy();
      }
    }
  });

  it('names the branches served, and says "all branches"', () => {
    const stores = [
      { id: 'a', name: 'Crater' },
      { id: 'b', name: 'Mualla' },
    ];
    const texts = en.couriers;
    expect(branchList({ allBranches: true, storeIds: [] }, stores, texts)).toBe('All branches');
    expect(branchList({ allBranches: false, storeIds: ['b', 'z'] }, stores, texts)).toBe(
      'Mualla، Another branch',
    );
  });

  it('the nomination confirmation does not say whether the number has an account', () => {
    for (const t of [en, ar]) {
      const text = t.couriers.nominated('X');
      expect(text).toContain('X');
    }
    expect(en.couriers.nominated('X')).toContain('Operations must approve');
    expect(en.couriers.nominated('X')).toContain('must accept');
  });

  it('refusals are explained', () => {
    for (const code of [
      'COURIER_HAS_ACTIVE_DELIVERY',
      'NOMINATION_EXISTS',
      'NOMINATION_EXPIRED',
      'COURIER_EMPLOYMENT_ENDED',
      'INVALID_PHONE',
    ]) {
      expect(describeError(en, 'en', code, 'raw')).not.toBe('raw');
      expect(describeError(ar, 'ar', code, 'raw')).not.toBe(ar.common.unexpected(code));
    }
  });
});
