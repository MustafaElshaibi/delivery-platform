import { describe, expect, it } from 'vitest';
import { supportAr, supportErrorsAr } from '../../src/i18n/support.ar';
import { supportEn, supportErrorsEn } from '../../src/i18n/support.en';
import {
  attemptFor,
  isSupportNotification,
  TICKET_CATEGORIES,
  textLength,
  ticketTone,
  validBody,
  validSubject,
} from '../../src/lib/support';

describe('support helpers (T-SUPPORT-002)', () => {
  it('counts trimmed text in code points, as the server does', () => {
    expect(textLength('  😀😀  ')).toBe(2);
    expect(validSubject('😀😀')).toBe(false);
    expect(validSubject('abc')).toBe(true);
    expect(validSubject('😀'.repeat(140))).toBe(true);
    expect(validSubject('a'.repeat(141))).toBe(false);
    expect(validBody('   ')).toBe(false);
    expect(validBody('a'.repeat(4000))).toBe(true);
    expect(validBody('a'.repeat(4001))).toBe(false);
  });

  it('keeps one key per attempt and takes a new one when the content changes', () => {
    let n = 0;
    const key = () => `key-${(n += 1)}`;
    const first = attemptFor(null, ['ORDER', 'Late', 'Where is it?'], key);
    expect(attemptFor(first, ['ORDER', ' Late ', 'Where is it?'], key)).toBe(first);
    const changed = attemptFor(first, ['ORDER', 'Late', 'Where is my order?'], key);
    expect(changed.key).not.toBe(first.key);
  });

  it('reacts only to support notifications of this portal', () => {
    expect(isSupportNotification({ app: 'MERCHANT_WEB', type: 'SUPPORT_TICKET_REPLIED' })).toBe(
      true,
    );
    expect(isSupportNotification({ app: 'CUSTOMER_APP', type: 'SUPPORT_TICKET_REPLIED' })).toBe(
      false,
    );
    expect(isSupportNotification({ app: 'MERCHANT_WEB', type: 'ORDER_ACCEPTED' })).toBe(false);
    expect(isSupportNotification(undefined)).toBe(false);
  });

  it('marks what waits for the member', () => {
    expect(ticketTone('WAITING_REQUESTER')).toBe('amber');
    expect(ticketTone('RESOLVED')).toBe('green');
    expect(ticketTone('CLOSED')).toBe('slate');
  });

  it('names every category and status in both languages', () => {
    for (const texts of [supportEn, supportAr]) {
      for (const category of TICKET_CATEGORIES) expect(texts.categories[category]).toBeTruthy();
      for (const status of ['OPEN', 'IN_PROGRESS', 'WAITING_REQUESTER', 'RESOLVED', 'CLOSED']) {
        expect(texts.statuses[status]).toBeTruthy();
      }
    }
    expect(Object.keys(supportErrorsAr)).toEqual(Object.keys(supportErrorsEn));
  });
});
