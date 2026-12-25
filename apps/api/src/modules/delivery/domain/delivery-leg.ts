/**
 * The courier pool of a delivery (D-014). STORE: the merchant's own couriers. PLATFORM: platform
 * couriers. A STORE_FIRST_THEN_PLATFORM delivery starts on STORE and may move to PLATFORM, never
 * back. Framework-free.
 */
export type DeliveryLegValue = 'STORE' | 'PLATFORM';

export type LegChangeReasonValue =
  | 'STORE_LEG_TIMEOUT'
  | 'STORE_LEG_DECLINED'
  | 'NO_STORE_COURIER'
  /** The store owes the platform its debt limit or more, so platform couriers collect (D-074). */
  | 'STORE_DEBT_LIMIT'
  | 'STAFF';

export const initialLeg = (
  mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
): DeliveryLegValue => (mode === 'PLATFORM_ONLY' ? 'PLATFORM' : 'STORE');

/** The store leg's turn is over after this many offers or minutes (policy `dispatch.store_leg`). */
export const storeLegExceeded = (
  policy: { maxOffers: number; maxMinutes: number },
  leg: { offersMade: number; minutes: number },
): boolean => leg.offersMade >= policy.maxOffers || leg.minutes >= policy.maxMinutes;

/** Cash collected on the store leg is the merchant's; the platform books no custody of it (D-012). */
export const custodyOf = (leg: DeliveryLegValue): 'PLATFORM' | 'MERCHANT' =>
  leg === 'STORE' ? 'MERCHANT' : 'PLATFORM';
