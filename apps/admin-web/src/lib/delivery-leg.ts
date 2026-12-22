/**
 * Delivery legs and courier kinds (T-DELIVERY-011, D-014) as the console shows them. Which actions
 * are offered only; the API decides and re-checks every one under lock.
 */

/** Staff may stop waiting for the store's couriers: STORE_FIRST, still searching on the store leg. */
export function canGiveToPlatform(d: { mode: string; leg: string; status: string }): boolean {
  return d.mode === 'STORE_FIRST_THEN_PLATFORM' && d.leg === 'STORE' && d.status === 'SEARCHING';
}

/** Which explanation the assign picker shows: the couriers of the delivery's leg only. */
export function pickerFits(d: {
  mode: string;
  leg: string;
}): 'PLATFORM' | 'STORE_ONLY' | 'STORE_FIRST' {
  if (d.leg === 'PLATFORM') return 'PLATFORM';
  return d.mode === 'STORE_ONLY' ? 'STORE_ONLY' : 'STORE_FIRST';
}
