/** Display helpers for the delivery screens (codes come from the API; these are only labels). */

/** Short, readable order reference (same as the merchant board: last 6 characters of the id). */
export const shortRef = (id: string) => `#${id.replace(/-/g, '').slice(-6).toUpperCase()}`;

/** "3 min", "2 h 5 min", "just now" since an ISO time. */
export function formatAge(iso: string, now: number = Date.now()): string {
  const minutes = Math.max(0, Math.floor((now - new Date(iso).getTime()) / 60_000));
  if (minutes < 1) return 'less than a minute';
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  const rest = minutes % 60;
  if (hours < 48) return rest ? `${hours} h ${rest} min` : `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

/** "350 m", "2.4 km". */
export function formatDistance(metres: number | null): string {
  if (metres === null) return 'no location yet';
  return metres < 1000 ? `${metres} m` : `${(metres / 1000).toFixed(1)} km`;
}

export const INCIDENT_CAUSE: Record<string, string> = {
  CUSTOMER_UNREACHABLE: 'Customer unreachable',
  INCORRECT_ADDRESS: 'Incorrect address',
  CUSTOMER_REFUSED: 'Customer refused the order',
  COURIER_PROBLEM: 'Courier problem',
  MERCHANT_ERROR: 'Merchant error',
  GOODS_DAMAGED_OR_MISSING: 'Goods damaged or missing',
  PLATFORM_FAILURE: 'Platform failure',
  SAFETY_INCIDENT: 'Safety incident',
};

export const RESOLUTION: Record<string, string> = {
  RETURNED_TO_STORE: 'Returned to the store',
  DISPOSED: 'Disposed of',
  LOST: 'Lost',
};

export const RESPONSIBLE_PARTY: Record<string, string> = {
  UNDETERMINED: 'Not determined',
  CUSTOMER: 'Customer',
  COURIER: 'Courier',
  MERCHANT: 'Merchant',
  PLATFORM: 'Platform',
};

export const ESCALATION_REASON: Record<string, string> = {
  OFFERS_EXHAUSTED: 'Offered to several couriers, nobody accepted',
  SEARCH_TIMEOUT: 'Searching for too long',
};
