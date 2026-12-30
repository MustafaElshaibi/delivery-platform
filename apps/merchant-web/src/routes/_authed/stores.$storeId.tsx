import { createFileRoute, Link, Outlet, useLocation } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { Icon } from '../../components/icon';
import { Alert, Badge, Loading } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { useBranch } from '../../lib/branch';

/** One branch: header and tabs. Each tab loads what it needs; the API scopes every call. */
export const Route = createFileRoute('/_authed/stores/$storeId')({ component: BranchLayout });

function BranchLayout() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, membership, can } = useBranch(storeId);
  const { pathname } = useLocation();
  const tabs = useRef<HTMLElement>(null);
  const ready = store.isSuccess;
  // Tabs that need a permission appear once the membership has loaded.
  const role = membership?.role;
  // On a phone the tabs scroll sideways: keep the open one in view.
  useEffect(() => {
    tabs.current
      ?.querySelector('[aria-current]')
      ?.scrollIntoView({ block: 'nearest', inline: 'center' });
  }, [pathname, ready, role]);

  if (store.isPending) return <Loading>{t.common.loading}</Loading>;
  if (store.isError) return <Alert>{t.branch.loadFailed}</Alert>;
  if (!store.data.ok) return <Alert>{describe(store.data.error)}</Alert>;
  const s = store.data.value;
  // The name in the reader's language first, the other one beside it.
  const [main, second] =
    locale === 'ar' && s.nameAr ? [s.nameAr, s.name] : [s.name, s.nameAr ?? null];

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="ws-title-lg">
          <bdi>{main}</bdi>
          {second && <bdi className="ms-3 font-normal text-text-muted">{second}</bdi>}
        </h1>
        <Badge tone={s.openNow.open ? 'green' : 'amber'}>
          <span data-testid="open-now">{t.openReason[s.openNow.reason] ?? s.openNow.reason}</span>
        </Badge>
        {membership && (
          <span className="ws-body-sm text-text-muted">
            {membership.merchantName} · {t.roles[membership.role] ?? membership.role}
          </span>
        )}
      </div>
      <nav
        ref={tabs}
        className="ws-row -mx-4 px-4 pb-1 sm:mx-0 sm:px-0"
        aria-label={t.branch.sections}
      >
        {can('orders.handle') && (
          <Link to="/stores/$storeId/orders" params={{ storeId }} className="tab">
            <Icon name="receipt" small />
            {t.branch.orders}
          </Link>
        )}
        <Link
          to="/stores/$storeId"
          params={{ storeId }}
          className="tab"
          activeOptions={{ exact: true }}
        >
          <Icon name="clock" small />
          {t.branch.branchAndHours}
        </Link>
        {can('sales.view') && (
          <Link to="/stores/$storeId/sales" params={{ storeId }} className="tab">
            <Icon name="chart" small />
            {t.sales.tab}
          </Link>
        )}
        {can('reviews.view') && (
          <Link to="/stores/$storeId/reviews" params={{ storeId }} className="tab">
            <Icon name="star" small />
            {t.branch.reviews}
          </Link>
        )}
        {can('orders.handle') && (
          <Link to="/stores/$storeId/claims" params={{ storeId }} className="tab">
            <Icon name="receipt" small />
            {t.claims.tab}
          </Link>
        )}
        {can('offers.manage') && (
          <Link to="/stores/$storeId/offers" params={{ storeId }} className="tab">
            <Icon name="tag" small />
            {t.offers.tab}
          </Link>
        )}
        <Link to="/stores/$storeId/catalog" params={{ storeId }} className="tab">
          <Icon name="pot" small />
          {t.branch.menu}
        </Link>
        {s.inventoryMode === 'TRACKED' && (
          <Link to="/stores/$storeId/stock" params={{ storeId }} className="tab">
            <Icon name="bag" small />
            {t.branch.stock}
          </Link>
        )}
      </nav>
      <Outlet />
    </div>
  );
}
