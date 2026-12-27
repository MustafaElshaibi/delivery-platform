import { useQuery } from '@tanstack/react-query';
import { createFileRoute, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Alert, Badge, Button, Card, Loading, PageHead } from '../../components/ui';
import { useDescribeError, useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import { useHydrated } from '../../lib/use-hydrated';
import { storageStatus } from '../../server/storage.functions';

/** Whether the file storage works (T-WEB-021). Shows no keys and no addresses. */
export const Route = createFileRoute('/_authed/storage')({
  beforeLoad: ({ context }) => {
    if (!hasPermission(context.profile, 'audit.read')) throw redirect({ to: '/' });
  },
  component: StoragePage,
});

function StoragePage() {
  const t = useT();
  const s = t.storage;
  const describe = useDescribeError();
  const hydrated = useHydrated();
  const statusFn = useServerFn(storageStatus);
  const status = useQuery({
    queryKey: ['storage-status'],
    queryFn: () => statusFn(),
    staleTime: 0,
  });
  const v = status.data?.ok ? status.data.value : null;
  const state = !v ? null : !v.configured ? 'notConfigured' : v.reachable ? 'ok' : 'unreachable';
  return (
    <div className="space-y-6">
      <PageHead title={s.title} intro={s.intro} />
      {status.isPending && <Loading>{t.common.loading}</Loading>}
      {status.isError && <Alert>{t.common.unexpected('NETWORK')}</Alert>}
      {status.data && !status.data.ok && <Alert>{describe(status.data.error)}</Alert>}
      {v && state && (
        <Card title={s.state} data-testid="storage-status" data-state={state}>
          <Badge tone={state === 'ok' ? 'good' : state === 'unreachable' ? 'bad' : 'warn'}>
            {s[state]}
          </Badge>
          <p className="mt-3">{s[`${state}Text`]}</p>
          <dl className="mt-5 divide-y divide-border">
            {(
              [
                [s.publicBucket, s.publicHint, v.publicBucket],
                [s.privateBucket, s.privateHint, v.privateBucket],
                [s.detail, null, v.detail],
              ] as const
            ).map(([label, hint, value]) => (
              <div
                key={label}
                className="flex flex-wrap items-baseline justify-between gap-x-4 py-3"
              >
                <dt>
                  {label}
                  {hint && <span className="block ws-caption ws-muted">{hint}</span>}
                </dt>
                <dd>
                  <bdi dir="ltr">{value}</bdi>
                </dd>
              </div>
            ))}
          </dl>
          <div className="mt-4">
            <Button
              variant="ghost"
              disabled={!hydrated || status.isFetching}
              onClick={() => void status.refetch()}
            >
              {s.again}
            </Button>
          </div>
        </Card>
      )}
    </div>
  );
}
