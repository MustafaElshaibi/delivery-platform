import { DomainError } from '../../../common/errors/domain-error.js';
import {
  assertTransition,
  canTransition,
  customerStatusOf,
  isTerminal,
  ORDER_STATUSES,
  type OrderActor,
  type OrderStatus,
  sourcesFor,
} from './order-state.js';

const ACTORS: OrderActor[] = ['CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM'];

/** The approved matrix written out independently of the implementation (order-lifecycle §1, §8). */
const EXPECTED: Record<string, OrderActor[]> = {
  'AWAITING_PAYMENT→PLACED': ['SYSTEM'],
  'AWAITING_PAYMENT→CANCELLED': ['CUSTOMER', 'SUPPORT', 'ADMIN', 'SYSTEM'],
  'PLACED→ACCEPTED': ['MERCHANT'],
  'PLACED→REJECTED': ['MERCHANT'],
  'PLACED→EXPIRED': ['SYSTEM'],
  'PLACED→CANCELLED': ['CUSTOMER', 'SUPPORT', 'ADMIN'],
  'ACCEPTED→PREPARING': ['MERCHANT'],
  'PREPARING→READY': ['MERCHANT'],
  'ACCEPTED→CANCELLED': ['SUPPORT', 'ADMIN'],
  'PREPARING→CANCELLED': ['SUPPORT', 'ADMIN'],
  'READY→CANCELLED': ['SUPPORT', 'ADMIN'],
  'READY→COMPLETED': ['SYSTEM'],
  'READY→FULFILLMENT_FAILED': ['SYSTEM', 'SUPPORT', 'ADMIN'],
};

function codeOf(fn: () => void): string | undefined {
  try {
    fn();
  } catch (error) {
    return (error as DomainError).code;
  }
  return undefined;
}

describe('Order state machine (D-005)', () => {
  it('allows exactly the approved transitions, for exactly the approved actors', () => {
    let checked = 0;
    for (const from of ORDER_STATUSES) {
      for (const to of ORDER_STATUSES) {
        for (const actor of ACTORS) {
          const expected = EXPECTED[`${from}→${to}`]?.includes(actor) ?? false;
          expect({ from, to, actor, allowed: canTransition(from, to, actor) }).toEqual({
            from,
            to,
            actor,
            allowed: expected,
          });
          checked += 1;
        }
      }
    }
    expect(checked).toBe(10 * 10 * 5);
  });

  it('terminal states never move again', () => {
    for (const from of ORDER_STATUSES.filter(isTerminal)) {
      for (const to of ORDER_STATUSES) {
        for (const actor of ACTORS) expect(canTransition(from, to, actor)).toBe(false);
      }
    }
    expect(ORDER_STATUSES.filter(isTerminal)).toEqual([
      'COMPLETED',
      'REJECTED',
      'EXPIRED',
      'CANCELLED',
      'FULFILLMENT_FAILED',
    ]);
  });

  it('customers cancel only before acceptance (D-007); after that it is support', () => {
    expect(sourcesFor('CANCELLED', 'CUSTOMER').sort()).toEqual(['AWAITING_PAYMENT', 'PLACED']);
    expect(sourcesFor('CANCELLED', 'SUPPORT').sort()).toEqual([
      'ACCEPTED',
      'AWAITING_PAYMENT',
      'PLACED',
      'PREPARING',
      'READY',
    ]);
    expect(sourcesFor('CANCELLED', 'MERCHANT')).toEqual([]);
    expect(sourcesFor('CANCELLED', 'MERCHANT', 'UNAVAILABLE_CANCEL_POLICY')).toEqual(['PLACED']);
    expect(codeOf(() => assertTransition('PLACED', 'CANCELLED', 'MERCHANT', 'OTHER'))).toBe(
      'ORDER_ACTION_NOT_ALLOWED',
    );
  });

  it('distinguishes stale state (409) from a wrong actor (403); terminal moves need a reason', () => {
    expect(codeOf(() => assertTransition('ACCEPTED', 'ACCEPTED', 'MERCHANT'))).toBe(
      'ORDER_STATE_CONFLICT',
    );
    expect(codeOf(() => assertTransition('EXPIRED', 'ACCEPTED', 'MERCHANT'))).toBe(
      'ORDER_STATE_CONFLICT',
    );
    expect(codeOf(() => assertTransition('ACCEPTED', 'CANCELLED', 'CUSTOMER', 'x'))).toBe(
      'ORDER_ACTION_NOT_ALLOWED',
    );
    expect(codeOf(() => assertTransition('PLACED', 'REJECTED', 'MERCHANT'))).toBe(
      'REASON_REQUIRED',
    );
    expect(codeOf(() => assertTransition('PLACED', 'REJECTED', 'MERCHANT', '  '))).toBe(
      'REASON_REQUIRED',
    );
    expect(codeOf(() => assertTransition('PLACED', 'REJECTED', 'MERCHANT', 'OUT_OF_STOCK'))).toBe(
      undefined,
    );
    expect(codeOf(() => assertTransition('PLACED', 'ACCEPTED', 'MERCHANT'))).toBe(undefined);
  });
});

describe('Customer-facing status (order-lifecycle §6, first matching rule wins)', () => {
  const cases: [Parameters<typeof customerStatusOf>[0], string, boolean?][] = [
    [{ order: 'CANCELLED', refund: 'REQUESTED' }, 'CANCELLED_REFUND_PENDING'],
    [{ order: 'REJECTED', refund: 'PROCESSING' }, 'CANCELLED_REFUND_PENDING'],
    [{ order: 'EXPIRED', refund: 'UNKNOWN' }, 'CANCELLED_REFUND_PENDING'],
    [{ order: 'CANCELLED', refund: 'SUCCEEDED' }, 'CANCELLED_REFUND_SUCCEEDED'],
    [{ order: 'CANCELLED', refund: 'FAILED' }, 'CANCELLED_REFUND_FAILED'],
    [{ order: 'CANCELLED' }, 'CANCELLED'],
    [{ order: 'REJECTED' }, 'REJECTED_BY_STORE'],
    [{ order: 'EXPIRED' }, 'STORE_DID_NOT_RESPOND'],
    [{ order: 'FULFILLMENT_FAILED', delivery: 'FAILED' }, 'DELIVERY_FAILED'],
    [{ order: 'COMPLETED', delivery: 'DELIVERED' }, 'DELIVERED'],
    [{ order: 'READY', delivery: 'FAILED' }, 'DELIVERY_PROBLEM'],
    [{ order: 'READY', delivery: 'PICKED_UP' }, 'ON_THE_WAY'],
    [{ order: 'READY', delivery: 'EN_ROUTE', pendingAmendment: true }, 'ON_THE_WAY'],
    [{ order: 'AWAITING_PAYMENT' }, 'COMPLETING_PAYMENT'],
    [{ order: 'PLACED' }, 'WAITING_FOR_STORE'],
    [{ order: 'PREPARING', pendingAmendment: true, delivery: 'ASSIGNED' }, 'ACTION_REQUIRED'],
    [{ order: 'READY', delivery: 'SEARCHING' }, 'READY_FINDING_COURIER'],
    [{ order: 'READY', delivery: 'PENDING' }, 'READY_FINDING_COURIER'],
    [{ order: 'READY', delivery: 'AT_STORE' }, 'READY_COURIER_ASSIGNED'],
    [{ order: 'ACCEPTED' }, 'BEING_PREPARED', false],
    [{ order: 'PREPARING', delivery: 'ASSIGNED' }, 'BEING_PREPARED', true],
  ];

  it.each(
    cases.map(([input, expected, courierAssigned]) => ({
      name: `${JSON.stringify(input)} → ${expected}`,
      input,
      expected,
      courierAssigned,
    })),
  )('$name', ({ input, expected, courierAssigned }) => {
    const result = customerStatusOf(input);
    expect(result.customerStatus).toBe(expected);
    if (courierAssigned !== undefined) expect(result.courierAssigned).toBe(courierAssigned);
  });

  it('gives exactly one answer for every order state and delivery combination', () => {
    const deliveries = [
      undefined,
      'PENDING',
      'SEARCHING',
      'ASSIGNED',
      'AT_STORE',
      'PICKED_UP',
      'EN_ROUTE',
      'DELIVERED',
      'FAILED',
      'RETURNED',
      'CANCELLED',
    ] as const;
    for (const order of ORDER_STATUSES as readonly OrderStatus[]) {
      for (const delivery of deliveries) {
        for (const pendingAmendment of [false, true]) {
          const result = customerStatusOf({ order, delivery, pendingAmendment });
          expect(typeof result.customerStatus).toBe('string');
        }
      }
    }
  });
});
