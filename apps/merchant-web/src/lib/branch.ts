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
  | 'orders.handle';

export type StoreView = components['schemas']['StoreDto'];
export type MembershipView = components['schemas']['MembershipDto'];

export const membershipsKey = ['memberships'] as const;
export const storeKey = (storeId: string) => ['store', storeId] as const;
export const catalogKey = (storeId: string) => ['catalog', storeId] as const;
export const stockKey = (storeId: string) => ['stock', storeId] as const;
export const ordersKey = (storeId: string) => ['orders', storeId] as const;
export const orderKey = (orderId: string) => ['order', orderId] as const;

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

export const OPEN_REASON: Record<string, string> = {
  OPEN: 'Open now',
  MERCHANT_NOT_ACTIVE: 'Merchant not approved yet',
  STORE_NOT_ACTIVE: 'Branch paused',
  TEMPORARILY_CLOSED: 'Temporarily closed',
  BUSY: 'Busy: not taking new orders',
  OUTSIDE_HOURS: 'Outside opening hours',
};

export const ROLE_LABEL: Record<string, string> = {
  OWNER: 'Owner',
  MANAGER: 'Manager',
  STAFF: 'Staff',
};
