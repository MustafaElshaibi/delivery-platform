import { createFileRoute, Link, Outlet, redirect, useLocation } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useCurrencyExponents } from '../../components/finance';
import { Icon } from '../../components/icon';
import { Button } from '../../components/ui';
import { useOverview } from '../../components/use-overview';
import { WaitingCount } from '../../components/waiting-count';
import { useT } from '../../i18n/i18n';
import { FINANCE_TABS, groupsFor, pageName } from '../../lib/menu';
import { hasPermission } from '../../lib/permissions';
import { waitingAt } from '../../lib/staff-work';

/**
 * Finance (R10): the tabs of the settlement pages, and of refunds and payment cases (T-WEB-016,
 * `payments.read`). Each tab is shown by its own permission; the pages and the API check again.
 */
export const Route = createFileRoute('/_authed/finance')({
  beforeLoad: ({ context }) => {
    if (
      !hasPermission(context.profile, 'settlements.read') &&
      !hasPermission(context.profile, 'accounting.read') &&
      !hasPermission(context.profile, 'payments.read') &&
      !hasPermission(context.profile, 'payments.outgoing.hold')
    ) {
      throw redirect({ to: '/' });
    }
  },
  component: FinanceLayout,
});

function FinanceLayout() {
  const t = useT();
  useCurrencyExponents(); // loads the currency digits once for every tab
  const { profile } = Route.useRouteContext();
  const { pathname } = useLocation();
  const overview = useOverview(hasPermission(profile, 'orders.read'));
  const work = overview.data?.ok ? overview.data.value.work : [];
  const groups = groupsFor(FINANCE_TABS, profile);
  const current = pageName(t, pathname);
  // On a phone the tabs are folded under the name of the open one.
  const [open, setOpen] = useState(false);
  useEffect(() => setOpen(false), [pathname]);
  return (
    <div className="space-y-5">
      <h1 className="ws-title-lg">{t.finance.title}</h1>
      <p className="max-w-3xl ws-body-sm text-text-muted">{t.finance.intro}</p>
      <Button
        variant="ghost"
        className="w-full justify-between sm:hidden"
        aria-expanded={open}
        aria-controls="finance-tabs"
        onClick={() => setOpen(!open)}
      >
        {current ?? t.overview.financeSections}
        <Icon name={open ? 'close' : 'plus'} small />
      </Button>
      <nav
        id="finance-tabs"
        className={`${open ? 'grid' : 'hidden'} gap-x-6 gap-y-3 sm:flex sm:flex-wrap`}
        aria-label={t.finance.nav}
        data-testid="finance-tabs"
      >
        {groups.map(({ title, pages }) => (
          <div key={title} role="group" aria-labelledby={`finance-${title}`}>
            <p id={`finance-${title}`} className="ws-caption ws-muted px-4">
              {t.overview.financeTabs[title]}
            </p>
            <ul className="flex flex-wrap gap-1">
              {pages.map((page) => {
                const count = waitingAt(work, page.to);
                return (
                  <li key={page.to} className="relative">
                    <Link to={page.to} className={`tab ${count ? 'pe-12' : ''}`}>
                      {page.label(t)}
                    </Link>
                    <WaitingCount
                      count={count}
                      className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2"
                    />
                  </li>
                );
              })}
            </ul>
          </div>
        ))}
      </nav>
      <Outlet />
    </div>
  );
}
