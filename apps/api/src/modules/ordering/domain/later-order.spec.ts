import { laterDispatchAt } from '../../delivery/domain/delivery-state.js';
import { closureAffects, type LaterAttentionInput, laterIssues, startBy } from './later-order.js';
import { canTransition, customerStatusOf } from './order-state.js';

const at = (time: string) => new Date(`2027-03-01T${time}:00Z`);
const order = {
  windowStart: at('12:00'),
  windowEnd: at('13:00'),
  travelAllowanceMinutes: 30,
  prepTimeMinutes: 15,
};
const input = (over: Partial<LaterAttentionInput> = {}): LaterAttentionInput => ({
  ...order,
  status: 'ACCEPTED',
  now: at('08:00'),
  reminderAt: at('07:00'),
  customerDeciding: false,
  acceptanceDeadline: at('07:30'),
  delivery: { status: 'PENDING', escalatedAt: null },
  store: { active: true, closures: [] },
  ...over,
});

describe('orders for a later time', () => {
  it('has to be started preparation plus travel before the window', () => {
    expect(startBy(order)).toEqual(at('11:15'));
  });

  it('is affected by a closure between having to start and the end of the window', () => {
    const closed = (from: string, to: string) =>
      closureAffects(order, { startsAt: at(from), endsAt: at(to) });
    expect(closed('10:00', '11:15')).toBe(false);
    expect(closed('10:00', '11:16')).toBe(true);
    expect(closed('12:59', '14:00')).toBe(true);
    expect(closed('13:00', '14:00')).toBe(false);
  });

  it('lists what staff should look at', () => {
    expect(laterIssues(input())).toEqual([]);
    expect(laterIssues(input({ status: 'PLACED' }))).toEqual(['UNANSWERED']);
    // The store cannot answer while the customer decides on a change (D-120).
    expect(laterIssues(input({ status: 'PLACED', customerDeciding: true }))).toEqual([]);
    expect(laterIssues(input({ now: at('11:15') }))).toEqual(['NOT_STARTED']);
    expect(laterIssues(input({ now: at('11:30') }))).toEqual(['NOT_STARTED', 'NO_COURIER']);
    expect(
      laterIssues(input({ delivery: { status: 'SEARCHING', escalatedAt: at('07:59') } })),
    ).toEqual(['NO_COURIER']);
    expect(laterIssues(input({ store: { active: false, closures: [] } }))).toEqual([
      'STORE_UNAVAILABLE',
    ]);
  });

  it('lets the customer cancel an accepted order only when it is a later one', () => {
    expect(canTransition('ACCEPTED', 'CANCELLED', 'CUSTOMER')).toBe(false);
    expect(canTransition('ACCEPTED', 'CANCELLED', 'CUSTOMER', null, true)).toBe(true);
    for (const from of ['PREPARING', 'READY'] as const) {
      expect(canTransition(from, 'CANCELLED', 'CUSTOMER', null, true)).toBe(false);
    }
    expect(canTransition('ACCEPTED', 'CANCELLED', 'MERCHANT', null, true)).toBe(false);
  });

  it('shows SCHEDULED only for an accepted later order', () => {
    const status = (over: { later?: boolean }) =>
      customerStatusOf({ order: 'ACCEPTED', ...over }).customerStatus;
    expect(status({ later: true })).toBe('SCHEDULED');
    expect(status({})).not.toBe('SCHEDULED');
  });

  it('searches for a courier travel plus lead before the window, never before acceptance', () => {
    expect(laterDispatchAt(at('08:00'), at('12:00'), 30, 15)).toEqual(at('11:15'));
    expect(laterDispatchAt(at('11:30'), at('12:00'), 30, 15)).toEqual(at('11:30'));
  });
});
