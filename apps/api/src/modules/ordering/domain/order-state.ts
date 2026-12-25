import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Order state machine approved as D-005 (docs/order-lifecycle.md §1, §6, §8). The order owns only
 * its own state; delivery, payment, refund and inventory states live in their domains and are
 * inputs here. Pure domain code: no framework, database or I/O.
 */

export const ORDER_STATUSES = [
  'AWAITING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FULFILLMENT_FAILED',
] as const;
export type OrderStatus = (typeof ORDER_STATUSES)[number];

export const TERMINAL_STATUSES: readonly OrderStatus[] = [
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FULFILLMENT_FAILED',
];

/** Who acts. SUPPORT/ADMIN still need the matching permission, checked by the caller. */
export type OrderActor = 'CUSTOMER' | 'MERCHANT' | 'SUPPORT' | 'ADMIN' | 'SYSTEM';

interface Rule {
  from: OrderStatus;
  to: OrderStatus;
  actors: readonly OrderActor[];
}

/** Every allowed transition (diagram in order-lifecycle §1, cancellation matrix §8). */
export const ORDER_TRANSITIONS: readonly Rule[] = [
  { from: 'AWAITING_PAYMENT', to: 'PLACED', actors: ['SYSTEM'] }, // payment policy met
  { from: 'AWAITING_PAYMENT', to: 'CANCELLED', actors: ['CUSTOMER', 'SUPPORT', 'ADMIN', 'SYSTEM'] },
  { from: 'PLACED', to: 'ACCEPTED', actors: ['MERCHANT'] }, // before acceptance_deadline
  { from: 'PLACED', to: 'REJECTED', actors: ['MERCHANT'] },
  { from: 'PLACED', to: 'EXPIRED', actors: ['SYSTEM'] }, // acceptance_deadline passed
  {
    from: 'PLACED',
    to: 'CANCELLED',
    actors: ['CUSTOMER', 'MERCHANT', 'SUPPORT', 'ADMIN', 'SYSTEM'],
  }, // D-015 unavailable items
  { from: 'ACCEPTED', to: 'PREPARING', actors: ['MERCHANT'] },
  { from: 'PREPARING', to: 'READY', actors: ['MERCHANT'] },
  { from: 'ACCEPTED', to: 'CANCELLED', actors: ['SUPPORT', 'ADMIN'] },
  { from: 'PREPARING', to: 'CANCELLED', actors: ['SUPPORT', 'ADMIN'] },
  { from: 'READY', to: 'CANCELLED', actors: ['SUPPORT', 'ADMIN'] }, // only before pickup
  { from: 'READY', to: 'COMPLETED', actors: ['SYSTEM'] }, // delivered + payment recorded
  { from: 'READY', to: 'FULFILLMENT_FAILED', actors: ['SYSTEM', 'SUPPORT', 'ADMIN'] },
];

/** Transitions that end the order need a reason code (D-007: every cancellation records why). */
const REASON_REQUIRED: readonly OrderStatus[] = [
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FULFILLMENT_FAILED',
];

export function isTerminal(status: OrderStatus): boolean {
  return TERMINAL_STATUSES.includes(status);
}

export const MERCHANT_UNAVAILABLE_CANCEL_REASONS = [
  'UNAVAILABLE_CANCEL_POLICY',
  'UNAVAILABLE_MINIMUM_NOT_MET',
  'UNAVAILABLE_NOTHING_REMAINS',
] as const;

/**
 * @param later an order for a later time (T-ORDER-011): D-109 lets its customer cancel it after
 *   acceptance (the deadline is checked where the clock is).
 */
export function canTransition(
  from: OrderStatus,
  to: OrderStatus,
  actor: OrderActor,
  reasonCode?: string | null,
  later = false,
): boolean {
  if (later && actor === 'CUSTOMER' && from === 'ACCEPTED' && to === 'CANCELLED') return true;
  if (
    actor === 'MERCHANT' &&
    from === 'PLACED' &&
    to === 'CANCELLED' &&
    !MERCHANT_UNAVAILABLE_CANCEL_REASONS.some((reason) => reason === reasonCode)
  )
    return false;
  if (
    actor === 'SYSTEM' &&
    from === 'PLACED' &&
    to === 'CANCELLED' &&
    ![
      'AMENDMENT_RESPONSE_TIMEOUT',
      'UNAVAILABLE_MINIMUM_NOT_MET',
      'UNAVAILABLE_NOTHING_REMAINS',
    ].includes(reasonCode ?? '')
  )
    return false;
  return ORDER_TRANSITIONS.some((r) => r.from === from && r.to === to && r.actors.includes(actor));
}

/** Source states from which `actor` may move an order to `to` (for conditional updates). */
export function sourcesFor(
  to: OrderStatus,
  actor: OrderActor,
  reasonCode?: string | null,
): OrderStatus[] {
  return ORDER_TRANSITIONS.filter(
    (r) => r.to === to && canTransition(r.from, r.to, actor, reasonCode),
  ).map((r) => r.from);
}

export function orderStateConflict(current: OrderStatus, to: OrderStatus): DomainError {
  return new DomainError(
    'CONFLICT',
    'ORDER_STATE_CONFLICT',
    `The order is ${current} and cannot become ${to}.`,
    [{ field: 'status', issue: current }],
  );
}

/**
 * Validates a transition before the conditional update runs. A state that does not allow the move
 * is a conflict (409, the client's view is stale); a state that allows it for someone else is
 * forbidden for this actor (403).
 */
export function assertTransition(
  from: OrderStatus,
  to: OrderStatus,
  actor: OrderActor,
  reasonCode?: string | null,
  later = false,
): void {
  if (!ORDER_TRANSITIONS.some((r) => r.from === from && r.to === to)) {
    throw orderStateConflict(from, to);
  }
  if (!canTransition(from, to, actor, reasonCode, later)) {
    throw new DomainError(
      'FORBIDDEN',
      'ORDER_ACTION_NOT_ALLOWED',
      'You cannot make this change to the order.',
      [{ field: 'status', issue: `${actor} cannot move ${from} → ${to}` }],
    );
  }
  if (REASON_REQUIRED.includes(to) && !reasonCode?.trim()) {
    throw new DomainError('INVALID_INPUT', 'REASON_REQUIRED', 'A reason is required.', [
      { field: 'reason', issue: `required for ${to}` },
    ]);
  }
}

// ── Customer-facing status (order-lifecycle §6) ─────────────────────────────

export type DeliveryStatus =
  | 'PENDING'
  | 'SEARCHING'
  | 'ASSIGNED'
  | 'AT_STORE'
  | 'PICKED_UP'
  | 'EN_ROUTE'
  | 'DELIVERED'
  | 'FAILED'
  | 'RETURNED'
  | 'CANCELLED';

export type RefundStatus = 'REQUESTED' | 'PROCESSING' | 'SUCCEEDED' | 'FAILED' | 'UNKNOWN';

export interface CustomerStatusInput {
  order: OrderStatus;
  /** Absent until the order has a delivery (created at acceptance). */
  delivery?: DeliveryStatus;
  /** Latest refund of the order, if any. */
  refund?: RefundStatus;
  pendingAmendment?: boolean;
  /** The order has a delivery window (T-ORDER-011). */
  later?: boolean;
}

export interface CustomerStatus {
  customerStatus: string;
  courierAssigned?: boolean;
}

/**
 * Evaluated top to bottom; the first matching rule wins, so overlapping combinations always give
 * one answer. Clients receive this and never derive it themselves.
 */
export function customerStatusOf(input: CustomerStatusInput): CustomerStatus {
  const { order, delivery, refund } = input;
  const endedWithoutDelivery = order === 'CANCELLED' || order === 'REJECTED' || order === 'EXPIRED';
  if (endedWithoutDelivery && refund) {
    const state = refund === 'SUCCEEDED' || refund === 'FAILED' ? refund : 'PENDING';
    return { customerStatus: `CANCELLED_REFUND_${state}` };
  }
  if (order === 'CANCELLED') return { customerStatus: 'CANCELLED' };
  if (order === 'REJECTED') return { customerStatus: 'REJECTED_BY_STORE' };
  if (order === 'EXPIRED') return { customerStatus: 'STORE_DID_NOT_RESPOND' };
  if (order === 'FULFILLMENT_FAILED') return { customerStatus: 'DELIVERY_FAILED' };
  if (order === 'COMPLETED') return { customerStatus: 'DELIVERED' };
  if (delivery === 'FAILED') return { customerStatus: 'DELIVERY_PROBLEM' };
  if (delivery === 'PICKED_UP' || delivery === 'EN_ROUTE') return { customerStatus: 'ON_THE_WAY' };
  if (order === 'AWAITING_PAYMENT') return { customerStatus: 'COMPLETING_PAYMENT' };
  if (input.pendingAmendment) return { customerStatus: 'ACTION_REQUIRED' };
  if (order === 'PLACED') return { customerStatus: 'WAITING_FOR_STORE' };
  const courierAssigned = delivery === 'ASSIGNED' || delivery === 'AT_STORE';
  if (order === 'READY') {
    return {
      customerStatus: courierAssigned ? 'READY_COURIER_ASSIGNED' : 'READY_FINDING_COURIER',
    };
  }
  // An accepted later order that nobody has started (D-109).
  if (order === 'ACCEPTED' && input.later) {
    return { customerStatus: 'SCHEDULED', courierAssigned };
  }
  // ACCEPTED / PREPARING
  return { customerStatus: 'BEING_PREPARED', courierAssigned };
}
