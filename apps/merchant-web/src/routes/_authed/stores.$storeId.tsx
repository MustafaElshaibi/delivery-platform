import { createFileRoute, Link, Outlet } from '@tanstack/react-router';
import { Alert, Badge } from '../../components/ui';
import { useDescribeError, useLocale, useT } from '../../i18n/i18n';
import { useBranch } from '../../lib/branch';

/** One branch: header and tabs. Each tab loads what it needs; the API scopes every call. */
export const Route = createFileRoute('/_authed/stores/$storeId')({ component: BranchLayout });

const tab = 'rounded-md px-3 py-1.5 text-sm hover:bg-slate-100';
const activeTab = 'bg-slate-900 text-white hover:bg-slate-900';

function BranchLayout() {
  const t = useT();
  const locale = useLocale();
  const describe = useDescribeError();
  const { storeId } = Route.useParams();
  const { store, membership, can } = useBranch(storeId);

  if (store.isPending) return <p className="text-sm text-slate-500">{t.common.loading}</p>;
  if (store.isError) return <Alert>{t.branch.loadFailed}</Alert>;
  if (!store.data.ok) return <Alert>{describe(store.data.error)}</Alert>;
  const s = store.data.value;
  // The name in the reader's language first, the other one beside it.
  const [main, second] =
    locale === 'ar' && s.nameAr ? [s.nameAr, s.name] : [s.name, s.nameAr ?? null];

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        {t.branch.back}
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          <bdi>{main}</bdi>
          {second && <bdi className="ms-3 text-slate-500">{second}</bdi>}
        </h1>
        <Badge tone={s.openNow.open ? 'green' : 'slate'}>
          <span data-testid="open-now">{t.openReason[s.openNow.reason] ?? s.openNow.reason}</span>
        </Badge>
        {membership && (
          <span className="text-sm text-slate-500">
            {membership.merchantName} · {t.roles[membership.role] ?? membership.role}
          </span>
        )}
      </div>
      <nav className="flex gap-2" aria-label={t.branch.sections}>
        {can('orders.handle') && (
          <Link
            to="/stores/$storeId/orders"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            {t.branch.orders}
          </Link>
        )}
        <Link
          to="/stores/$storeId"
          params={{ storeId }}
          className={tab}
          activeOptions={{ exact: true }}
          activeProps={{ className: activeTab }}
        >
          {t.branch.branchAndHours}
        </Link>
        {can('reviews.view') && (
          <Link
            to="/stores/$storeId/reviews"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            {t.branch.reviews}
          </Link>
        )}
        {can('offers.manage') && (
          <Link
            to="/stores/$storeId/offers"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            {t.offers.tab}
          </Link>
        )}
        <Link
          to="/stores/$storeId/catalog"
          params={{ storeId }}
          className={tab}
          activeProps={{ className: activeTab }}
        >
          {t.branch.menu}
        </Link>
        {s.inventoryMode === 'TRACKED' && (
          <Link
            to="/stores/$storeId/stock"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            {t.branch.stock}
          </Link>
        )}
      </nav>
      <Outlet />
    </div>
  );
}
