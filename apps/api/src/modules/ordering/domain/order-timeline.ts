/** What a customer is told about the way of an order, in the order it normally happens. */
export const TIMELINE_STEPS = [
  'PLACED',
  'ACCEPTED',
  'COURIER_FOUND',
  'PREPARING',
  'READY',
  'COURIER_AT_STORE',
  'ON_THE_WAY',
  'DELIVERED',
  'ENDED',
] as const;
export type TimelineStep = (typeof TIMELINE_STEPS)[number];

export interface TimelineEntry {
  step: TimelineStep;
  at: Date;
}

interface Change {
  toStatus: string;
  createdAt: Date;
}

const ORDER_STEPS: Partial<Record<string, TimelineStep>> = {
  PLACED: 'PLACED',
  ACCEPTED: 'ACCEPTED',
  PREPARING: 'PREPARING',
  READY: 'READY',
  COMPLETED: 'DELIVERED',
  REJECTED: 'ENDED',
  EXPIRED: 'ENDED',
  CANCELLED: 'ENDED',
  FULFILLMENT_FAILED: 'ENDED',
};

const DELIVERY_STEPS: Partial<Record<string, TimelineStep>> = {
  ASSIGNED: 'COURIER_FOUND',
  AT_STORE: 'COURIER_AT_STORE',
  PICKED_UP: 'ON_THE_WAY',
};

/**
 * The steps an order has passed, oldest first. `delivery` is the history of the delivery that
 * counts. A courier who gave the delivery back is forgotten: the search starts again.
 */
export function orderTimeline(order: readonly Change[], delivery: readonly Change[]) {
  const reached = new Map<TimelineStep, Date>();
  const oldestFirst = (a: Change, b: Change) => a.createdAt.getTime() - b.createdAt.getTime();
  for (const change of [...delivery].sort(oldestFirst)) {
    if (change.toStatus === 'SEARCHING' || change.toStatus === 'PENDING') reached.clear();
    const step = DELIVERY_STEPS[change.toStatus];
    if (step) reached.set(step, change.createdAt);
  }
  for (const change of [...order].sort(oldestFirst)) {
    const step = ORDER_STEPS[change.toStatus];
    if (step && !reached.has(step)) reached.set(step, change.createdAt);
  }
  return [...reached]
    .map(([step, at]): TimelineEntry => ({ step, at }))
    .sort(
      (a, b) =>
        a.at.getTime() - b.at.getTime() ||
        TIMELINE_STEPS.indexOf(a.step) - TIMELINE_STEPS.indexOf(b.step),
    );
}

/**
 * About when the store will have the order ready: its acceptance plus the branch's own usual
 * preparation time. Null when that says nothing: not being prepared, for a later time, or the
 * time has passed. It is the store's figure, never a promise of when the order arrives.
 */
export function readyAround(
  order: { status: string; acceptedAt: Date | null; windowStart: Date | null },
  prepTimeMinutes: number | undefined,
  now: Date,
): Date | null {
  if (order.status !== 'ACCEPTED' && order.status !== 'PREPARING') return null;
  if (!order.acceptedAt || order.windowStart || prepTimeMinutes === undefined) return null;
  const at = new Date(order.acceptedAt.getTime() + prepTimeMinutes * 60_000);
  return at > now ? at : null;
}
