import { useQuery } from '@tanstack/react-query';
import { createFileRoute, Link } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Icon, type IconName } from '../../components/icon';
import { buttonClass, Card } from '../../components/ui';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';
import {
  listEscalated,
  listIncidents,
  listPendingHandovers,
} from '../../server/deliveries.functions';

export const Route = createFileRoute('/_authed/')({
  component: Overview,
});

/** Real data only: what waits for a person now, and the account. No placeholder statistics. */
function Overview() {
  const t = useT();
  const { profile } = Route.useRouteContext();
  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.overview.welcome(profile.displayName)}</h1>
      {hasPermission(profile, 'deliveries.manage') && <Attention />}
      <Card title={t.overview.account}>
        <dl className="grid gap-x-6 gap-y-2 sm:grid-cols-[10rem_1fr]">
          <dt className="ws-muted">{t.common.email}</dt>
          <dd>
            <bdi>{profile.email}</bdi>
          </dd>
          <dt className="ws-muted">{t.overview.roles}</dt>
          <dd data-testid="roles" data-roles={profile.roles.join(',')}>
            {profile.roles.map((r) => t.roles[r] ?? r).join('، ')}
          </dd>
          <dt className="ws-muted">{t.overview.twoFactor}</dt>
          <dd>{profile.mfaEnabled ? t.overview.enabled : t.overview.notEnabled}</dd>
        </dl>
      </Card>
    </div>
  );
}

/** The three lists of the deliveries page as counts; the same requests and cache entries. */
function Attention() {
  const t = useT();
  const escalatedFn = useServerFn(listEscalated);
  const handoversFn = useServerFn(listPendingHandovers);
  const incidentsFn = useServerFn(listIncidents);
  const live = { staleTime: 0, refetchInterval: 15_000 } as const;
  const escalated = useQuery({
    queryKey: ['admin-deliveries-escalated'],
    queryFn: () => escalatedFn(),
    ...live,
  });
  const handovers = useQuery({
    queryKey: ['admin-deliveries-handover-pending'],
    queryFn: () => handoversFn(),
    ...live,
  });
  const incidents = useQuery({
    queryKey: ['admin-delivery-incidents', 'OPEN'],
    queryFn: () => incidentsFn({ data: { status: 'OPEN' } }),
    ...live,
  });
  const count = (list: { data?: { ok: boolean; value?: unknown[] } | undefined }) =>
    list.data?.ok ? (list.data.value?.length ?? 0) : null;
  const rows: { icon: IconName; label: string; n: number | null }[] = [
    { icon: 'bike', label: t.overview.waitingCourier, n: count(escalated) },
    { icon: 'clock', label: t.overview.waitingCode, n: count(handovers) },
    { icon: 'alert', label: t.overview.toResolve, n: count(incidents) },
  ];
  return (
    <Card
      title={t.overview.attention}
      data-testid="attention"
      actions={
        <Link to="/deliveries" className={buttonClass({ variant: 'soft', size: 'sm' })}>
          {t.overview.seeAll}
        </Link>
      }
    >
      <dl className="grid gap-4 sm:grid-cols-3">
        {rows.map(({ icon, label, n }) => (
          <div key={icon} className="flex items-center gap-3">
            <span
              className={`grid size-12 flex-none place-items-center rounded-control ${
                n ? 'bg-warning-soft text-warning' : 'bg-surface-sunken text-text-muted'
              }`}
            >
              <Icon name={icon} />
            </span>
            <div className="flex flex-col-reverse">
              <dt className="ws-body-sm ws-muted">{label}</dt>
              {/* A dash until the number is known: a failed request is not "none". */}
              <dd className="ws-title-lg">{n ?? '—'}</dd>
            </div>
          </div>
        ))}
      </dl>
    </Card>
  );
}
