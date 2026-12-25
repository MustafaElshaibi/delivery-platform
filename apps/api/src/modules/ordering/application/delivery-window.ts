import { type WindowView, windowView } from '../../merchants/merchants.public.js';
import { startBy } from '../domain/later-order.js';

/** The window columns of an order, as every read selects them. */
export interface OrderWindowColumns {
  windowStart: Date | null;
  windowEnd: Date | null;
  windowTimeZone: string | null;
}

/** The delivery window of an order, on the store's clock; null for an order for now. */
export function deliveryWindowOf(o: OrderWindowColumns): WindowView | null {
  return o.windowStart && o.windowEnd && o.windowTimeZone
    ? windowView({ startsAt: o.windowStart, endsAt: o.windowEnd }, o.windowTimeZone)
    : null;
}

/** When the store must have started a later order to keep its window; null for now. */
export function startByOf(o: {
  windowStart: Date | null;
  travelAllowanceMinutes: number | null;
  prepTimeMinutes: number;
}): Date | null {
  return o.windowStart && o.travelAllowanceMinutes !== null
    ? startBy({
        windowStart: o.windowStart,
        travelAllowanceMinutes: o.travelAllowanceMinutes,
        prepTimeMinutes: o.prepTimeMinutes,
      })
    : null;
}
