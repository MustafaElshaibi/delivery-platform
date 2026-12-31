import { createFileRoute, Link } from '@tanstack/react-router';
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
 * Where a shift starts (T-WEB-018): how the day is going, and the work this role can do now, each
 * count leading to its page. Real numbers only, read again every half minute.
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
  const waiting = (
    <Card title={t.overview.attention} data-testid="attention">
      <p className="-mt-2 mb-4 ws-body-sm ws-muted">{t.overview.attentionIntro}</p>
      {overview.isPending && <Loading shape="table">{t.common.loading}</Loading>}
      {overview.data && !overview.data.ok && <Alert>{describe(overview.data.error)}</Alert>}
      {data && <WorkList work={data.work} />}
    </Card>
  );
  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-end gap-x-6 gap-y-1">
        <div>
          <h1 className="ws-title-lg">{t.overview.welcome(profile.displayName)}</h1>
          <p className="ws-body-sm ws-muted">
            <span data-testid="roles" data-roles={profile.roles.join(',')}>
              {profile.roles.map((r) => t.roles[r] ?? r).join('، ')}
            </span>
            {!profile.mfaEnabled && (
              <>
                {' · '}
                <Link to="/account" className="link">
                  {t.overview.twoFactorOff}
                </Link>
              </>
            )}
          </p>
        </div>
        {data && (
          <p className="ws-caption ws-muted sm:ms-auto">
            {t.overview.updated(time.format(new Date(data.generatedAt)))}
          </p>
        )}
      </header>
      {data ? <OrderWeek markets={data.markets} beside={waiting} /> : mayRead && waiting}
      {!mayRead && (
        <Card>
          <p className="ws-body-sm ws-muted">{t.overview.fromMenu}</p>
        </Card>
      )}
    </div>
  );
}
