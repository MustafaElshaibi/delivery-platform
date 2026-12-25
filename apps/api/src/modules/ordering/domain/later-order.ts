/**
 * Pure rules of an order for a later time (T-ORDER-011, D-100 to D-116). An order is one exactly
 * when it has a delivery window; its states are those of every order.
 */
import type { OrderStatus } from './order-state.js';

/** D-112: what counts against the customer's allowance of open later orders. */
export const LATER_OPEN_STATUSES: OrderStatus[] = [
  'AWAITING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
];

/** D-107: what takes a place in a window. An order that ended before handover frees it. */
export const WINDOW_HOLDING_STATUSES: OrderStatus[] = [
  ...LATER_OPEN_STATUSES,
  'COMPLETED',
  'FULFILLMENT_FAILED',
];

/**
 * The moment the store has to start by to keep the window: preparation and travel before it
 * begins (D-103, D-116).
 */
export function startBy(order: {
  windowStart: Date;
  travelAllowanceMinutes: number;
  prepTimeMinutes: number;
}): Date {
  return new Date(
    order.windowStart.getTime() - (order.travelAllowanceMinutes + order.prepTimeMinutes) * 60_000,
  );
}

/** Why staff should look at an open later order (D-108, D-110, D-116). */
export const LATER_ISSUES = [
  'UNANSWERED',
  'NOT_STARTED',
  'NO_COURIER',
  'STORE_UNAVAILABLE',
] as const;
export type LaterIssue = (typeof LATER_ISSUES)[number];

export interface LaterAttentionInput {
  status: OrderStatus;
  now: Date;
  windowStart: Date;
  windowEnd: Date;
  reminderAt: Date | null;
  /** A change waits for the customer, so the store cannot answer yet (D-120). */
  customerDeciding: boolean;
  acceptanceDeadline: Date | null;
  travelAllowanceMinutes: number;
  prepTimeMinutes: number;
  delivery?: { status: string; escalatedAt: Date | null };
  store: { active: boolean; closures: { startsAt: Date; endsAt: Date }[] };
}

/** Whether the store is closed at any time between having to start and the end of the window. */
export function closureAffects(
  order: {
    windowStart: Date;
    windowEnd: Date;
    travelAllowanceMinutes: number;
    prepTimeMinutes: number;
  },
  closure: { startsAt: Date; endsAt: Date },
): boolean {
  return closure.startsAt < order.windowEnd && startBy(order) < closure.endsAt;
}

export function laterIssues(o: LaterAttentionInput): LaterIssue[] {
  const issues: LaterIssue[] = [];
  const t = o.now.getTime();
  const waiting = o.status === 'PLACED' && !o.customerDeciding;
  if (waiting && o.reminderAt && o.reminderAt.getTime() <= t) issues.push('UNANSWERED');
  if (o.status === 'ACCEPTED' && startBy(o).getTime() <= t) issues.push('NOT_STARTED');
  const departure = o.windowStart.getTime() - o.travelAllowanceMinutes * 60_000;
  if (
    o.delivery &&
    (o.delivery.status === 'PENDING' || o.delivery.status === 'SEARCHING') &&
    (o.delivery.escalatedAt !== null || departure <= t)
  ) {
    issues.push('NO_COURIER');
  }
  if (!o.store.active || o.store.closures.some((c) => closureAffects(o, c))) {
    issues.push('STORE_UNAVAILABLE');
  }
  return issues;
}
