import { useQuery } from '@tanstack/react-query';
import { useServerFn } from '@tanstack/react-start';
import { getOverview } from '../server/overview.functions';

const REFRESH_MS = 30_000;

/** One request for the overview and the numbers of the menu; it pauses in a hidden tab. */
export function useOverview(enabled = true) {
  const overviewFn = useServerFn(getOverview);
  return useQuery({
    queryKey: ['admin-overview'],
    queryFn: () => overviewFn(),
    enabled,
    staleTime: REFRESH_MS / 2,
    refetchInterval: REFRESH_MS,
  });
}
