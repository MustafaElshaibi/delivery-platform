import { useRouterState } from '@tanstack/react-router';

/** A line across the top of the window while the next page is on its way. */
export function PageProgress() {
  const loading = useRouterState({ select: (s) => s.isLoading });
  return loading ? <div aria-hidden className="ws-progress print:hidden" /> : null;
}
