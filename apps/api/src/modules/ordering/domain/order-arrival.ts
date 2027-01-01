import { isTerminal, type OrderStatus } from './order-state.js';

/** The arrival time a customer was shown when ordering (D-175). */
export interface OrderArrival {
  fromMinutes: number;
  toMinutes: number;
  /** The same as times, once the store accepted; null before. */
  earliest: Date | null;
  latest: Date | null;
  /** The latest time has passed and the order is still under way. */
  isLate: boolean;
}

/**
 * The range kept on the order, counted from the store's acceptance. Null for an order without
 * one (for a later time, from before, or switched off) and once the order has ended.
 */
export function orderArrival(
  order: {
    status: OrderStatus;
    acceptedAt: Date | null;
    arrivalFromMinutes: number | null;
    arrivalToMinutes: number | null;
  },
  now: Date,
): OrderArrival | null {
  const { arrivalFromMinutes: fromMinutes, arrivalToMinutes: toMinutes, acceptedAt } = order;
  if (fromMinutes === null || toMinutes === null || isTerminal(order.status)) return null;
  const after = (minutes: number) =>
    acceptedAt ? new Date(acceptedAt.getTime() + minutes * 60_000) : null;
  const latest = after(toMinutes);
  return {
    fromMinutes,
    toMinutes,
    earliest: after(fromMinutes),
    latest,
    isLate: latest !== null && latest < now,
  };
}
