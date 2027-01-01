import type { PolicyValue } from '../../configuration/configuration.public.js';

/** About when an order arrives (D-175), in minutes counted from the store's acceptance. */
export interface ArrivalRange {
  fromMinutes: number;
  toMinutes: number;
}

const STEP = 5;

/**
 * The branch's own preparation time, the way by straight line and the handover, as a range that
 * starts on a whole five minutes and holds the estimate. Null where the estimate is switched off.
 * `meters` is measured to the point a customer may know, so the range of a branch with a hidden
 * address tells no more than its rounded point.
 */
export function arrivalRange(
  policy: PolicyValue<'order.arrival'>,
  prepTimeMinutes: number,
  meters: number,
): ArrivalRange | null {
  if (!policy.enabled) return null;
  const way = Math.ceil((meters * policy.minutesPerKm) / 1000);
  const estimate = prepTimeMinutes + policy.handoverMinutes + way;
  const fromMinutes = Math.floor(estimate / STEP) * STEP;
  return { fromMinutes, toMinutes: fromMinutes + policy.rangeMinutes };
}
