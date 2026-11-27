import { DomainError } from '../../../common/errors/domain-error.js';
import { remittanceShortageLines, shortageResolutionLines } from './cash-postings.js';
import { dayToClose, isOverdue, localDate, oldestHeldAt } from './cash-reconciliation.js';
import {
  assertCanDecide,
  assertCanPropose,
  cleanReason,
  resolvableShortage,
} from './cash-review.js';

const at = (iso: string) => new Date(iso);
const C = 'courier-1';

describe('cash reconciliation rules (T-SETTLEMENT-003)', () => {
  const collections = [
    { amountMinor: 100n, at: at('2026-11-25T10:00:00Z') },
    { amountMinor: 200n, at: at('2026-11-26T10:00:00Z') },
    { amountMinor: 300n, at: at('2026-11-27T10:00:00Z') },
  ];

  it('the oldest cash still held, first in first out', () => {
    expect(oldestHeldAt(collections, 0n)).toEqual(at('2026-11-25T10:00:00Z'));
    expect(oldestHeldAt(collections, 100n)).toEqual(at('2026-11-26T10:00:00Z'));
    expect(oldestHeldAt(collections, 250n)).toEqual(at('2026-11-26T10:00:00Z'));
    expect(oldestHeldAt(collections, 300n)).toEqual(at('2026-11-27T10:00:00Z'));
    expect(oldestHeldAt(collections, 600n)).toBeNull();
    expect(oldestHeldAt([], 0n)).toBeNull();
  });

  it('overdue only past the allowed hours', () => {
    const now = at('2026-11-27T12:00:00Z');
    expect(isOverdue(at('2026-11-26T12:00:00Z'), now, 24)).toBe(false);
    expect(isOverdue(at('2026-11-26T11:59:00Z'), now, 24)).toBe(true);
    expect(isOverdue(null, now, 1)).toBe(false);
  });

  it('the day to close is yesterday in the city, not in UTC', () => {
    // 22:30 UTC on the 27th is 01:30 on the 28th in Aden (UTC+3).
    const now = at('2026-11-27T22:30:00Z');
    expect(localDate(now, 'Asia/Aden')).toBe('2026-11-28');
    expect(dayToClose(now, 'Asia/Aden')).toBe('2026-11-27');
    expect(dayToClose(now, 'UTC')).toBe('2026-11-26');
    expect(dayToClose(at('2026-03-01T05:00:00Z'), 'Asia/Aden')).toBe('2026-02-28');
  });
});

describe('shortage review (four eyes, D-017b)', () => {
  it('only shortages are resolvable', () => {
    expect(
      resolvableShortage({ kind: 'COURIER_REMITTANCE_SHORTAGE', differenceMinor: -500n }),
    ).toBe(500n);
    expect(resolvableShortage({ kind: 'DISPUTED_COLLECTION', differenceMinor: -100n })).toBe(100n);
    for (const d of [
      { kind: 'OVERPAYMENT_KEPT' as const, differenceMinor: 100n },
      { kind: 'DISPUTED_COLLECTION' as const, differenceMinor: 0n },
    ]) {
      expect(() => resolvableShortage(d)).toThrow(
        expect.objectContaining({ code: 'DISCREPANCY_NOT_RESOLVABLE' }),
      );
    }
  });

  it('a proposal needs a reason and an open difference; the approver is someone else', () => {
    expect(() => cleanReason('  ok ')).toThrow(DomainError);
    expect(cleanReason('  Counted twice  ')).toBe('Counted twice');
    expect(() => assertCanPropose('PROPOSED')).toThrow(
      expect.objectContaining({ code: 'DISCREPANCY_STATE_CONFLICT' }),
    );
    expect(() => assertCanDecide({ status: 'PROPOSED', proposedBy: 'a' }, 'a')).toThrow(
      expect.objectContaining({ code: 'FOUR_EYES_REQUIRED' }),
    );
    expect(() => assertCanDecide({ status: 'OPEN', proposedBy: null }, 'b')).toThrow(
      expect.objectContaining({ code: 'DISCREPANCY_STATE_CONFLICT' }),
    );
    expect(() => assertCanDecide({ status: 'PROPOSED', proposedBy: 'a' }, 'b')).not.toThrow();
  });

  it('postings: a shortage leaves the courier into suspense; a resolution leaves suspense', () => {
    expect(remittanceShortageLines(C, 500n)).toEqual([
      { code: 'cash_remittance_suspense', ownerId: null, side: 'DEBIT', amountMinor: 500n },
      { code: 'courier_cash_in_hand', ownerId: C, side: 'CREDIT', amountMinor: 500n },
    ]);
    expect(shortageResolutionLines('REMITTANCE', 'COURIER_RESPONSIBLE', C, 500n)).toEqual([
      { code: 'courier_receivable', ownerId: C, side: 'DEBIT', amountMinor: 500n },
      { code: 'cash_remittance_suspense', ownerId: null, side: 'CREDIT', amountMinor: 500n },
    ]);
    expect(shortageResolutionLines('COLLECTION', 'WRITE_OFF', C, 70n)).toEqual([
      { code: 'expense_cash_loss', ownerId: null, side: 'DEBIT', amountMinor: 70n },
      { code: 'cash_collection_suspense', ownerId: null, side: 'CREDIT', amountMinor: 70n },
    ]);
  });
});
