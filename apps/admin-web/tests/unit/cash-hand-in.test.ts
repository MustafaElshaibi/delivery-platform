import { describe, expect, it } from 'vitest';
import { handInRequest, selectionTotal } from '../../src/lib/cash-hand-in';

const orders = [
  { paymentId: 'a', openMinor: '9007199254740993' },
  { paymentId: 'b', openMinor: '250' },
  { paymentId: 'c', openMinor: '50' },
];

describe('hand-in selection (T-SETTLEMENT-009)', () => {
  it('adds the ticked orders exactly, beyond what a number can hold', () => {
    expect(selectionTotal(orders, new Set(['a', 'c']))).toBe('9007199254741043');
    expect(selectionTotal(orders, new Set())).toBe('0');
  });

  it('sends the ticked orders oldest first with their total', () => {
    expect(handInRequest(orders, new Set(['c', 'b']), null)).toEqual({
      paymentIds: ['b', 'c'],
      amountMinor: '300',
      allowPartlyCoveredOrder: false,
    });
  });

  it('marks a smaller amount as partial, and refuses nothing, zero or more than the total', () => {
    expect(handInRequest(orders, new Set(['b', 'c']), '280')).toMatchObject({
      amountMinor: '280',
      allowPartlyCoveredOrder: true,
    });
    expect(handInRequest(orders, new Set(), null)).toBeNull();
    expect(handInRequest(orders, new Set(['b']), '0')).toBeNull();
    expect(handInRequest(orders, new Set(['b']), '251')).toBeNull();
  });
});
