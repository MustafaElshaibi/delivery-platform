import { DomainError } from '../../../common/errors/domain-error.js';

/**
 * Delivery state machine (D-005, docs/order-lifecycle.md §2, delivery-lifecycle.md). Pure. The
 * same edges are enforced by the `deliveries_guard` trigger.
 */

export const DELIVERY_STATUSES = [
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
export type DeliveryStatus = (typeof DELIVERY_STATUSES)[number];

/** Held by a courier (one at a time per courier, D-008). */
export const ACTIVE_STATUSES: readonly DeliveryStatus[] = [
  'ASSIGNED',
  'AT_STORE',
  'PICKED_UP',
  'EN_ROUTE',
];

/** Before pickup the courier can still be released; after it goods are in their custody. */
export const BEFORE_PICKUP: readonly DeliveryStatus[] = ['ASSIGNED', 'AT_STORE'];

export const DELIVERY_EDGES: readonly [DeliveryStatus, DeliveryStatus][] = [
  ['PENDING', 'SEARCHING'],
  ['SEARCHING', 'ASSIGNED'],
  ['ASSIGNED', 'SEARCHING'],
  ['ASSIGNED', 'AT_STORE'],
  ['AT_STORE', 'SEARCHING'],
  ['AT_STORE', 'PICKED_UP'],
  ['PICKED_UP', 'EN_ROUTE'],
  ['EN_ROUTE', 'DELIVERED'],
  ['PICKED_UP', 'FAILED'],
  ['EN_ROUTE', 'FAILED'],
  ['FAILED', 'RETURNED'],
  ['PENDING', 'CANCELLED'],
  ['SEARCHING', 'CANCELLED'],
  ['ASSIGNED', 'CANCELLED'],
  ['AT_STORE', 'CANCELLED'],
];

export function canMove(from: DeliveryStatus, to: DeliveryStatus): boolean {
  return DELIVERY_EDGES.some(([a, b]) => a === from && b === to);
}

export function deliveryStateConflict(current: DeliveryStatus, to: DeliveryStatus): DomainError {
  return new DomainError(
    'CONFLICT',
    'DELIVERY_STATE_CONFLICT',
    `The delivery is ${current} and cannot become ${to}.`,
    [{ field: 'status', issue: current }],
  );
}

export function assertMove(from: DeliveryStatus, to: DeliveryStatus): void {
  if (!canMove(from, to)) throw deliveryStateConflict(from, to);
}

/**
 * D-008 preparation-aware dispatch: the search starts `leadTimeMinutes` before the preparation
 * estimate ends, never before acceptance: accepted + max(0, preparation − lead time). A planning
 * estimate, not a road ETA (policy `dispatch.timing`).
 */
export function dispatchAt(
  acceptedAt: Date,
  prepTimeMinutes: number,
  leadTimeMinutes: number,
): Date {
  const delayMinutes = Math.max(0, prepTimeMinutes - leadTimeMinutes);
  return new Date(acceptedAt.getTime() + delayMinutes * 60_000);
}

/**
 * D-110: the search for a later order starts so that the courier can deliver from the start of
 * the window: the travel time allowed for plus the same lead before it, never before acceptance.
 */
export function laterDispatchAt(
  acceptedAt: Date,
  windowStartsAt: Date,
  travelAllowanceMinutes: number,
  leadTimeMinutes: number,
): Date {
  const at = windowStartsAt.getTime() - (travelAllowanceMinutes + leadTimeMinutes) * 60_000;
  return new Date(Math.max(acceptedAt.getTime(), at));
}
