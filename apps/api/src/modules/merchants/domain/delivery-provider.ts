/**
 * Who delivers, as told to a customer (T-ORDER-014, D-014). A branch with STORE_FIRST_THEN_PLATFORM
 * may use either until a courier actually delivers.
 */
export const DELIVERY_PROVIDERS = ['WASSEL', 'STORE', 'STORE_OR_WASSEL'] as const;

export type DeliveryProvider = (typeof DELIVERY_PROVIDERS)[number];

export function deliveryProviderOf(
  mode: 'PLATFORM_ONLY' | 'STORE_ONLY' | 'STORE_FIRST_THEN_PLATFORM',
): DeliveryProvider {
  if (mode === 'PLATFORM_ONLY') return 'WASSEL';
  return mode === 'STORE_ONLY' ? 'STORE' : 'STORE_OR_WASSEL';
}
