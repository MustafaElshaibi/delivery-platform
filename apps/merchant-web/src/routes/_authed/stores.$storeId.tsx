import { createFileRoute, Link, Outlet } from '@tanstack/react-router';
import { Alert, Badge, describeFailure } from '../../components/ui';
import { OPEN_REASON, ROLE_LABEL, useBranch } from '../../lib/branch';

/** One branch: header and tabs. Each tab loads what it needs; the API scopes every call. */
export const Route = createFileRoute('/_authed/stores/$storeId')({ component: BranchLayout });

const tab = 'rounded-md px-3 py-1.5 text-sm hover:bg-slate-100';
const activeTab = 'bg-slate-900 text-white hover:bg-slate-900';

function BranchLayout() {
  const { storeId } = Route.useParams();
  const { store, membership, can } = useBranch(storeId);

  if (store.isPending) return <p className="text-sm text-slate-500">Loading…</p>;
  if (store.isError) return <Alert>Could not load the branch. Try again.</Alert>;
  if (!store.data.ok) return <Alert>{describeFailure(store.data.error)}</Alert>;
  const s = store.data.value;

  return (
    <div className="space-y-6">
      <Link to="/" className="text-sm underline">
        ← My branches
      </Link>
      <div className="flex flex-wrap items-center gap-3">
        <h1 className="text-2xl font-semibold">
          {s.name}
          {s.nameAr && (
            <span dir="rtl" className="ml-3 text-slate-500">
              {s.nameAr}
            </span>
          )}
        </h1>
        <Badge tone={s.openNow.open ? 'green' : 'slate'}>
          <span data-testid="open-now">{OPEN_REASON[s.openNow.reason] ?? s.openNow.reason}</span>
        </Badge>
        {membership && (
          <span className="text-sm text-slate-500">
            {membership.merchantName} · {ROLE_LABEL[membership.role] ?? membership.role}
          </span>
        )}
      </div>
      <nav className="flex gap-2" aria-label="Branch sections">
        {can('orders.handle') && (
          <Link
            to="/stores/$storeId/orders"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            Orders
          </Link>
        )}
        <Link
          to="/stores/$storeId"
          params={{ storeId }}
          className={tab}
          activeOptions={{ exact: true }}
          activeProps={{ className: activeTab }}
        >
          Branch & hours
        </Link>
        <Link
          to="/stores/$storeId/catalog"
          params={{ storeId }}
          className={tab}
          activeProps={{ className: activeTab }}
        >
          Menu & products
        </Link>
        {s.inventoryMode === 'TRACKED' && (
          <Link
            to="/stores/$storeId/stock"
            params={{ storeId }}
            className={tab}
            activeProps={{ className: activeTab }}
          >
            Stock
          </Link>
        )}
      </nav>
      <Outlet />
    </div>
  );
}
