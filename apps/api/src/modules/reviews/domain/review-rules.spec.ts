import {
  averageText,
  cleanComment,
  creationBlock,
  editBlock,
  moderationReason,
  ratingSummary,
} from './review-rules.js';

describe('review rules (T-REVIEW-001)', () => {
  it('averages with one decimal, half up, from integers', () => {
    expect(averageText(13n, 3)).toBe('4.3'); // 4.333…
    expect(averageText(14n, 3)).toBe('4.7'); // 4.666…
    expect(averageText(17n, 4)).toBe('4.3'); // 4.25 rounds up
    expect(averageText(69n, 20)).toBe('3.5'); // 3.45 rounds up (a float would give 3.4)
    expect(averageText(5n, 1)).toBe('5.0');
    expect(averageText(1n, 1)).toBe('1.0');
  });

  it('shows no rating below the minimum count', () => {
    expect(ratingSummary(20n, 4, 5)).toBeNull();
    expect(ratingSummary(22n, 5, 5)).toEqual({ average: '4.4', count: 5 });
    expect(ratingSummary(0n, 0, 0)).toBeNull();
  });

  it('keeps plain text and refuses control characters', () => {
    expect(cleanComment('  Great food\r\nthank you  ')).toBe('Great food\nthank you');
    expect(cleanComment('شكرًا\u200f')).toBe('شكرًا\u200f');
    expect(cleanComment('   ')).toBeNull();
    expect(cleanComment(undefined)).toBeNull();
    for (const bad of ['a\u0000b', 'a\tb', 'a\u001bb', 'a\u0085b', 'a\u202eb', 'a\rb']) {
      expect(() => cleanComment(bad)).toThrow();
    }
    expect(cleanComment('😀'.repeat(1000))).toHaveLength(2000); // 1000 characters
    expect(() => cleanComment('a'.repeat(1001))).toThrow();
    expect(() => moderationReason(' a ')).toThrow();
    expect(moderationReason(' abusive ')).toBe('abusive');
  });

  const now = new Date('2026-05-20T12:00:00Z');
  const completed = {
    enabled: true,
    windowDays: 14,
    orderStatus: 'COMPLETED',
    completedAt: new Date('2026-05-10T12:00:00Z'),
    delivered: true,
    now,
  };

  it('allows a review only of a delivered, completed order inside the window', () => {
    expect(creationBlock(completed)).toBeNull();
    expect(creationBlock({ ...completed, enabled: false })).toBe('REVIEWS_DISABLED');
    for (const orderStatus of ['PLACED', 'READY', 'CANCELLED', 'FULFILLMENT_FAILED']) {
      expect(creationBlock({ ...completed, orderStatus })).toBe('REVIEW_ORDER_NOT_COMPLETED');
    }
    expect(creationBlock({ ...completed, delivered: false })).toBe('REVIEW_ORDER_NOT_DELIVERED');
    expect(creationBlock({ ...completed, windowDays: 10 })).toBe('REVIEW_WINDOW_CLOSED');
    expect(creationBlock({ ...completed, windowDays: 11 })).toBeNull();
  });

  it('freezes a review after the edit window or when staff hid it', () => {
    const open = { enabled: true, hidden: false, editableUntil: new Date(now.getTime() + 1), now };
    expect(editBlock(open)).toBeNull();
    expect(editBlock({ ...open, editableUntil: now })).toBe('REVIEW_EDIT_WINDOW_CLOSED');
    expect(editBlock({ ...open, hidden: true })).toBe('REVIEW_HIDDEN');
    expect(editBlock({ ...open, enabled: false })).toBe('REVIEWS_DISABLED');
  });
});
