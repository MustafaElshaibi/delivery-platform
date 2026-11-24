import { createFileRoute } from '@tanstack/react-router';
import { Card } from '../../components/ui';

export const Route = createFileRoute('/_authed/')({
  component: Overview,
});

/**
 * Real account data only. Operational dashboards (orders, couriers, finance) are added with
 * their modules — no placeholder statistics.
 */
function Overview() {
  const { profile } = Route.useRouteContext();
  return (
    <div className="space-y-6">
      <h1 className="text-2xl font-semibold">Welcome, {profile.displayName}</h1>
      <Card title="Your account">
        <dl className="grid grid-cols-[10rem_1fr] gap-y-2 text-sm">
          <dt className="text-slate-500">Email</dt>
          <dd>{profile.email}</dd>
          <dt className="text-slate-500">Roles</dt>
          <dd data-testid="roles">{profile.roles.join(', ')}</dd>
          <dt className="text-slate-500">Two-factor</dt>
          <dd>{profile.mfaEnabled ? 'Enabled' : 'Not enabled'}</dd>
        </dl>
      </Card>
      <p className="text-sm text-slate-500">
        Orders, dispatch, merchants and finance screens arrive with their backend modules.
      </p>
    </div>
  );
}
