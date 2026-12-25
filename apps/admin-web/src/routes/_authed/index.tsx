import { createFileRoute } from '@tanstack/react-router';
import { OrderWeek } from '../../components/order-week';
import { Alert, Card, Loading } from '../../components/ui';
import { useOverview } from '../../components/use-overview';
import { WorkList } from '../../components/work-list';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { intlLocale } from '../../i18n/locale';
import { hasPermission } from '../../lib/permissions';

export const Route = createFileRoute('/_authed/')({
  component: Overview,
});

/**
 * Where a shift starts (T-WEB-018): the work this role can do now, each count leading to its
 * page, then how the day is going. Real numbers only, read again every half minute.
 */
function Overview() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { profile } = Route.useRouteContext();
  const mayRead = hasPermission(profile, 'orders.read');
  const overview = useOverview(profile);
  const data = overview.data?.ok ? overview.data.value : null;
  const time = new Intl.DateTimeFormat(intlLocale(locale), { timeStyle: 'short' });
  return (
    <div className="space-y-6">
      <h1 className="ws-title-lg">{t.overview.welcome(profile.displayName)}</h1>
      {mayRead && (
        <Card
          title={t.overview.attention}
          data-testid="attention"
          actions={
            data && (
              <span className="ws-caption ws-muted">
                {t.overview.updated(time.format(new Date(data.generatedAt)))}
              </span>
            )
          }
        >
          <p className="-mt-2 mb-4 ws-body-sm ws-muted">{t.overview.attentionIntro}</p>
          {overview.isPending && <Loading>{t.common.loading}</Loading>}
          {overview.data && !overview.data.ok && <Alert>{describe(overview.data.error)}</Alert>}
          {data && <WorkList work={data.work} />}
        </Card>
      )}
      {data && <OrderWeek markets={data.markets} />}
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
