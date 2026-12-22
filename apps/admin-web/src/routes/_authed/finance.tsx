import { createFileRoute, Link, Outlet, redirect } from '@tanstack/react-router';
import { useCurrencyExponents } from '../../components/finance';
import { useT } from '../../i18n/i18n';
import { hasPermission } from '../../lib/permissions';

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
  const settle = hasPermission(profile, 'settlements.read');
  const account = hasPermission(profile, 'accounting.read');
  const payments = hasPermission(profile, 'payments.read');
  const active = { className: 'font-semibold border-b-2 border-slate-900' };
  const tab = 'pb-1';
  return (
    <div className="space-y-5">
      <h1 className="text-2xl font-semibold">{t.finance.title}</h1>
      <p className="max-w-3xl text-sm text-slate-600">{t.finance.intro}</p>
      <nav className="flex flex-wrap gap-x-5 gap-y-2 text-sm" data-testid="finance-tabs">
        {(settle || account) && (
          <Link to="/finance/overview" className={tab} activeProps={active}>
            {t.finance.tabs.overview}
          </Link>
        )}
        {(settle || account) && (
          <Link to="/finance/reports" className={tab} activeProps={active}>
            {t.finance.tabs.reports}
          </Link>
        )}
        {payments && (
          <Link to="/finance/refunds" className={tab} activeProps={active}>
            {t.refunds.tabs.refunds}
          </Link>
        )}
        {payments && (
          <Link to="/finance/payment-cases" className={tab} activeProps={active}>
            {t.refunds.tabs.cases}
          </Link>
        )}
        {settle && (
          <Link to="/finance/statements" className={tab} activeProps={active}>
            {t.finance.tabs.statements}
          </Link>
        )}
        {settle && (
          <Link to="/finance/payouts" className={tab} activeProps={active}>
            {t.finance.tabs.payouts}
          </Link>
        )}
        {settle && (
          <Link to="/finance/destinations" className={tab} activeProps={active}>
            {t.finance.tabs.destinations}
          </Link>
        )}
        {settle && (
          <Link to="/finance/collections" className={tab} activeProps={active}>
            {t.finance.tabs.collections}
          </Link>
        )}
        {hasPermission(profile, 'payments.outgoing.hold') && (
          <Link to="/finance/outgoing-money" className={tab} activeProps={active}>
            {t.outgoing.tab}
          </Link>
        )}
        {account && (
          <Link to="/finance/adjustments" className={tab} activeProps={active}>
            {t.finance.tabs.adjustments}
          </Link>
        )}
        {settle && (
          <Link to="/finance/cases" className={tab} activeProps={active}>
            {t.finance.tabs.cases}
          </Link>
        )}
        {account && (
          <Link to="/finance/posting-rules" className={tab} activeProps={active}>
            {t.finance.tabs.postingRules}
          </Link>
        )}
        {account && (
          <Link to="/accounting" className={tab}>
            {t.finance.tabs.accounting}
          </Link>
        )}
        {account && (
          <Link to="/ledger-reports" className={tab}>
            {t.finance.tabs.ledger}
          </Link>
        )}
      </nav>
      <Outlet />
    </div>
  );
}
