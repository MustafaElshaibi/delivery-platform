import type { components } from '@dp/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getMemberships, getStore } from '../server/portal.functions';

/**
 * Capabilities the API grants per merchant role (GET /merchant/memberships → capabilities).
 * The portal only uses them to decide which controls to show; the API checks them again.
 */
export type Capability =
  | 'merchant.view'
  | 'store.settings'
  | 'store.hours'
  | 'members.manage'
  | 'catalog.manage'
  | 'inventory.manage'
  | 'inventory.availability'
  | 'orders.handle'
  | 'reviews.view'
  | 'settlements.view'
  | 'sales.view'
  | 'couriers.manage'
  | 'offers.manage';

export type StoreView = components['schemas']['StoreDto'];
export type MembershipView = components['schemas']['MembershipDto'];

export const membershipsKey = ['memberships'] as const;
export const storeKey = (storeId: string) => ['store', storeId] as const;
export const catalogKey = (storeId: string) => ['catalog', storeId] as const;
export const stockKey = (storeId: string) => ['stock', storeId] as const;
export const ordersKey = (storeId: string) => ['orders', storeId] as const;
export const orderKey = (orderId: string) => ['order', orderId] as const;
/** Orders waiting for an answer, across the member's branches. */
export const waitingKey = ['waiting-orders'] as const;
/** Accepted later orders due to start, and cancelled later orders, likewise. */
export const toStartKey = ['orders-to-start'] as const;
export const cancelledKey = ['cancelled-orders'] as const;

export function useMemberships() {
  const fn = useServerFn(getMemberships);
  return useQuery({ queryKey: membershipsKey, queryFn: () => fn() });
}

/** The branch, plus what the signed-in member may do there. */
export function useBranch(storeId: string) {
  const storeFn = useServerFn(getStore);
  const store = useQuery({
    queryKey: storeKey(storeId),
    queryFn: () => storeFn({ data: { storeId } }),
  });
  const memberships = useMemberships();
  const membership = memberships.data?.ok
    ? memberships.data.value.find((m) => m.stores.some((s) => s.id === storeId))
    : undefined;
  const can = (capability: Capability) => membership?.capabilities.includes(capability) ?? false;
  return { store, membership, can };
}

/** Puts a StoreDto returned by a mutation into the cache (every branch mutation returns it). */
export function useStoreCache(storeId: string) {
  const queryClient = useQueryClient();
  return {
    put: (value: StoreView) => {
      queryClient.setQueryData(storeKey(storeId), { ok: true, value });
      void queryClient.invalidateQueries({ queryKey: membershipsKey });
    },
  };
}
