import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { hasPermission } from '../lib/permissions';
import { OVERVIEW_KEY } from '../lib/staff-work';
import { getOverview } from '../server/overview.functions';

const REFRESH_MS = 30_000;

/**
 * The waiting work and the day's orders. One cache entry for the overview, the menu and the
 * finance tabs; only the layout asks again by itself (`refresh`), and never in a hidden tab.
 */
export function useOverview(profile: { permissions: string[] }, refresh = false) {
  const overviewFn = useServerFn(getOverview);
  return useQuery({
    queryKey: OVERVIEW_KEY,
    queryFn: () => overviewFn(),
    enabled: hasPermission(profile, 'orders.read'),
    staleTime: REFRESH_MS / 2,
    refetchInterval: refresh && REFRESH_MS,
  });
}
