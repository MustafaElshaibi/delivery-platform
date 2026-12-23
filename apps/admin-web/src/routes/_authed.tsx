import { createFileRoute, Link, Outlet, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { BrandMark } from '../components/brand-mark';
import { StepUpDialog } from '../components/step-up-dialog';
import { Button } from '../components/ui';
import { LanguageSwitch, useLocale, useT } from '../i18n/i18n';
import { nextStepFor } from '../lib/auth-flow';
import { hasPermission } from '../lib/permissions';
import { getAuthState, logout } from '../server/auth.functions';

/**
 * Layout for signed-in staff. This guard is navigation UX only: every server function enforces
 * the session itself and the NestJS API enforces permissions.
 */
export const Route = createFileRoute('/_authed')({
  beforeLoad: async () => {
    const state = await getAuthState();
    if (!state.authenticated) throw redirect({ to: '/login' });
    if (state.mfa !== 'SATISFIED') throw redirect({ to: nextStepFor(state.mfa) });
    return { profile: state.profile };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const t = useT();
  const ar = useLocale() === 'ar';
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate();
  const logoutFn = useServerFn(logout);
  const active = { className: 'font-semibold' };
  return (
    <div className="min-h-screen">
      <header className="border-t-4 border-b border-t-brand-primary border-b-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
          <BrandMark />
          <Link to="/" activeProps={active} activeOptions={{ exact: true }}>
            {t.nav.overview}
          </Link>
          <Link to="/users" activeProps={active}>
            {t.nav.users}
          </Link>
          {hasPermission(profile, 'merchants.manage') && (
            <Link to="/merchants" activeProps={active}>
              {t.nav.merchants}
            </Link>
          )}
          {hasPermission(profile, 'merchants.manage') && (
            <Link to="/applications" activeProps={active}>
              {t.nav.applications}
            </Link>
          )}
          {hasPermission(profile, 'store_types.manage') && (
            <Link to="/store-types" activeProps={active}>
              {t.nav.storeTypes}
            </Link>
          )}
          {hasPermission(profile, 'promotions.read') && (
            <Link to="/promo-codes" activeProps={active}>
              {t.promotions.nav.codes}
            </Link>
          )}
          {hasPermission(profile, 'promotions.read') && (
            <Link to="/store-offers" activeProps={active}>
              {t.promotions.nav.offers}
            </Link>
          )}
          {hasPermission(profile, 'couriers.manage') && (
            <Link to="/couriers" activeProps={active}>
              {t.nav.couriers}
            </Link>
          )}
          {hasPermission(profile, 'deliveries.manage') &&
            hasPermission(profile, 'courier_cash.read') && (
              <Link to="/courier-directory" activeProps={active}>
                {t.nav.courierDirectory}
              </Link>
            )}
          {hasPermission(profile, 'users.read') && (
            <Link to="/customers" activeProps={active}>
              {t.nav.customers}
            </Link>
          )}
          {hasPermission(profile, 'orders.read') && (
            <Link to="/orders" activeProps={active}>
              {t.nav.orders}
            </Link>
          )}
          {hasPermission(profile, 'support.read') && (
            <Link to="/support" activeProps={active}>
              {t.nav.support}
            </Link>
          )}
          {hasPermission(profile, 'reviews.read') && (
            <Link to="/reviews" activeProps={active}>
              {t.nav.reviews}
            </Link>
          )}
          {hasPermission(profile, 'deliveries.manage') && (
            <Link to="/deliveries" activeProps={active}>
              {t.nav.deliveries}
            </Link>
          )}
          {hasPermission(profile, 'courier_cash.read') && (
            <Link to="/courier-cash" activeProps={active}>
              {t.nav.courierCash}
            </Link>
          )}
          {hasPermission(profile, 'courier_cash.read') && (
            <Link to="/cash-reconciliation" activeProps={active}>
              {t.nav.reconciliation}
            </Link>
          )}
          {hasPermission(profile, 'compensation.read') && (
            <Link to="/compensation" activeProps={active}>
              {t.nav.compensation}
            </Link>
          )}
          {hasPermission(profile, 'courier.pay.read') && (
            <Link to="/courier-additions" activeProps={active}>
              {t.nav.additions}
            </Link>
          )}
          {hasPermission(profile, 'pricing.manage') && (
            <Link to="/delivery-fees" activeProps={active}>
              {t.nav.deliveryFees}
            </Link>
          )}
          {hasPermission(profile, 'pricing.manage') && (
            <Link to="/commission" activeProps={active}>
              {t.nav.commission}
            </Link>
          )}
          {hasPermission(profile, 'policies.read') && (
            <Link to="/courier-pay" activeProps={active}>
              {t.nav.courierPay}
            </Link>
          )}
          {hasPermission(profile, 'policies.read') && (
            <Link to="/policies" activeProps={active}>
              {t.nav.policies}
            </Link>
          )}
          {hasPermission(profile, 'retention.read') && (
            <Link to="/retention" activeProps={active}>
              {t.nav.retention}
            </Link>
          )}
          {hasPermission(profile, 'audit.read') && (
            <Link to="/audit-log" activeProps={active}>
              {t.nav.auditLog}
            </Link>
          )}
          {hasPermission(profile, 'operations.failed_jobs') && (
            <Link to="/failed-jobs" activeProps={active}>
              {t.nav.failedJobs}
            </Link>
          )}
          {hasPermission(profile, 'notifications.templates.read') && (
            <Link to="/notification-templates" activeProps={active}>
              {t.nav.notificationTemplates}
            </Link>
          )}
          {hasPermission(profile, 'geo.manage') && (
            <Link to="/geo" activeProps={active}>
              {t.nav.geography}
            </Link>
          )}
          {hasPermission(profile, 'branding.manage') && (
            <Link to="/branding" activeProps={active}>
              {t.nav.branding}
            </Link>
          )}
          {hasPermission(profile, 'communications.manage') && (
            <Link to="/communications" activeProps={active}>
              {t.nav.communications}
            </Link>
          )}
          {(hasPermission(profile, 'settlements.read') ||
            hasPermission(profile, 'accounting.read') ||
            hasPermission(profile, 'payments.read') ||
            hasPermission(profile, 'payments.outgoing.hold')) && (
            <Link to="/finance" activeProps={active}>
              {t.finance.nav}
            </Link>
          )}
          {hasPermission(profile, 'payments.providers.read') && (
            <Link to="/payment-providers" activeProps={active}>
              {ar ? 'مزودو الدفع' : 'Payment providers'}
            </Link>
          )}
          {hasPermission(profile, 'accounting.read') && (
            <Link to="/accounting" activeProps={active}>
              {ar ? 'التقارير المحاسبية' : 'Accounting reports'}
            </Link>
          )}
          {hasPermission(profile, 'accounting.read') && (
            <Link to="/ledger-reports" activeProps={active}>
              {ar ? 'تقارير دفتر الأستاذ' : 'Ledger reports'}
            </Link>
          )}
          {hasPermission(profile, 'maps.manage') && (
            <Link to="/maps" activeProps={active}>
              {t.nav.maps}
            </Link>
          )}
          {hasPermission(profile, 'roles.platform.manage') && (
            <Link to="/staff" activeProps={active}>
              {t.nav.staff}
            </Link>
          )}
          <Link to="/account" activeProps={active}>
            {t.account.title}
          </Link>
          <span className="ms-auto text-slate-500" data-testid="signed-in-as">
            {profile.displayName} (<bdi>{profile.email}</bdi>)
          </span>
          <LanguageSwitch />
          <Button
            variant="ghost"
            onClick={async () => {
              await logoutFn();
              await navigate({ to: '/login' });
            }}
          >
            {t.common.signOut}
          </Button>
        </nav>
      </header>
      <StepUpDialog />
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
