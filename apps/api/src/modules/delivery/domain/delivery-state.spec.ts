import { DomainError } from '../../../common/errors/domain-error.js';
import { assertMove, canMove, DELIVERY_STATUSES, dispatchAt } from './delivery-state.js';

/** Written out independently from order-lifecycle.md §2. */
const APPROVED = new Set([
  'PENDING→SEARCHING',
  'SEARCHING→ASSIGNED',
  'ASSIGNED→SEARCHING',
  'ASSIGNED→AT_STORE',
  'AT_STORE→SEARCHING',
  'AT_STORE→PICKED_UP',
  'PICKED_UP→EN_ROUTE',
  'EN_ROUTE→DELIVERED',
  'PICKED_UP→FAILED',
  'EN_ROUTE→FAILED',
  'FAILED→RETURNED',
  'PENDING→CANCELLED',
  'SEARCHING→CANCELLED',
  'ASSIGNED→CANCELLED',
  'AT_STORE→CANCELLED',
]);

describe('Delivery state machine (D-005)', () => {
  it('allows exactly the approved edges', () => {
    for (const from of DELIVERY_STATUSES) {
      for (const to of DELIVERY_STATUSES) {
        expect({ edge: `${from}→${to}`, ok: canMove(from, to) }).toEqual({
          edge: `${from}→${to}`,
          ok: APPROVED.has(`${from}→${to}`),
        });
      }
    }
  });

  it('never cancels after pickup and never undoes a delivery', () => {
    for (const from of ['PICKED_UP', 'EN_ROUTE', 'DELIVERED', 'FAILED', 'RETURNED'] as const) {
      expect(canMove(from, 'CANCELLED')).toBe(false);
    }
    for (const to of DELIVERY_STATUSES) expect(canMove('DELIVERED', to)).toBe(false);
    expect(canMove('FAILED', 'DELIVERED')).toBe(false); // a failure is never recorded as a delivery
  });

  it('reports conflicts with the current state', () => {
    try {
      assertMove('SEARCHING', 'PICKED_UP');
    } catch (error) {
      expect(error).toBeInstanceOf(DomainError);
      expect((error as DomainError).code).toBe('DELIVERY_STATE_CONFLICT');
      expect((error as DomainError).details).toEqual([{ field: 'status', issue: 'SEARCHING' }]);
    }
  });

  it('starts the search a lead time before preparation ends, never before acceptance', () => {
    const accepted = new Date('2026-11-25T12:00:00Z');
    // 25 min preparation, default lead time 10 min (D-008): search after 15 min.
    expect(dispatchAt(accepted, 25, 10)).toEqual(new Date('2026-11-25T12:15:00Z'));
    expect(dispatchAt(accepted, 20, 8)).toEqual(new Date('2026-11-25T12:12:00Z'));
    expect(dispatchAt(accepted, 5, 10)).toEqual(accepted); // quick preparation: at once
    expect(dispatchAt(accepted, 10, 0)).toEqual(new Date('2026-11-25T12:10:00Z'));
  });
});
