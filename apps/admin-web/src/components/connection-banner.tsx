import { type QueryClient, useQueryClient } from '@tanstack/react-query';
import { useCallback, useSyncExternalStore } from 'react';
import { useT } from '../i18n/i18n';
import { FIN } from './finance';
import { Alert, Button } from './ui';

/** Finance lists say it themselves, beside the list, with their own retry. */
const failing = (client: QueryClient) =>
  client
    .getQueryCache()
    .getAll()
    .filter((q) => q.isActive() && q.state.status === 'error' && q.queryKey[0] !== FIN);

/**
 * Says that something on this page could not be loaded or refreshed, for every query at once. An
 * API refusal is not one: it arrives as an answer and the page explains it.
 */
export function ConnectionBanner() {
  const t = useT();
  const client = useQueryClient();
  const subscribe = useCallback(
    (changed: () => void) => client.getQueryCache().subscribe(changed),
    [client],
  );
  const broken = useSyncExternalStore(
    subscribe,
    () => failing(client).length > 0,
    () => false,
  );
  if (!broken) return null;
  return (
    <div className="mb-6" data-testid="connection-failed">
      <Alert>
        <span className="flex flex-wrap items-center gap-3">
          {t.overview.connection}
          <Button
            variant="ghost"
            size="sm"
            onClick={() => failing(client).forEach((q) => void q.fetch().catch(() => undefined))}
          >
            {t.overview.retry}
          </Button>
        </span>
      </Alert>
    </div>
  );
}
