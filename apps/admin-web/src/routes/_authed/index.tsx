import { createFileRoute } from '@tanstack/react-router';
import { Card } from '../../components/ui';
import { useT } from '../../i18n/i18n';

export const Route = createFileRoute('/_authed/')({
  component: Overview,
});

/**
 * Real account data only. Operational dashboards (orders, couriers, finance) are added with
 * their modules — no placeholder statistics.
 */
function Overview() {
  const t = useT();
  const { profile } = Route.useRouteContext();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">{t.overview.welcome(profile.displayName)}</h1>
      <Card title={t.overview.account}>
        <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
          <dt className="text-slate-500">{t.common.email}</dt>
          <dd>
            <bdi>{profile.email}</bdi>
          </dd>
          <dt className="text-slate-500">{t.overview.roles}</dt>
          <dd data-testid="roles" data-roles={profile.roles.join(',')}>
            {profile.roles.map((r) => t.roles[r] ?? r).join('، ')}
          </dd>
          <dt className="text-slate-500">{t.overview.twoFactor}</dt>
          <dd>{profile.mfaEnabled ? t.overview.enabled : t.overview.notEnabled}</dd>
        </dl>
      </Card>
      <p className="text-sm text-slate-500">{t.overview.comingLater}</p>
    </div>
  );
}
