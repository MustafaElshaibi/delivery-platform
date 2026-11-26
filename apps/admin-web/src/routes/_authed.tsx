import { createFileRoute, Link, Outlet, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { Button } from '../components/ui';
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
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate();
  const logoutFn = useServerFn(logout);
  return (
    <div className="min-h-screen">
      <header className="border-b border-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl flex-wrap items-center gap-x-6 gap-y-2 px-4 py-3 text-sm">
          <span className="font-semibold">Delivery Platform · Admin</span>
          <Link to="/" activeProps={{ className: 'font-semibold' }} activeOptions={{ exact: true }}>
            Overview
          </Link>
          <Link to="/users" activeProps={{ className: 'font-semibold' }}>
            Users
          </Link>
          {hasPermission(profile, 'merchants.manage') && (
            <Link to="/merchants" activeProps={{ className: 'font-semibold' }}>
              Merchants
            </Link>
          )}
          {hasPermission(profile, 'couriers.manage') && (
            <Link to="/couriers" activeProps={{ className: 'font-semibold' }}>
              Couriers
            </Link>
          )}
          {hasPermission(profile, 'deliveries.manage') && (
            <Link to="/deliveries" activeProps={{ className: 'font-semibold' }}>
              Deliveries
            </Link>
          )}
          {hasPermission(profile, 'courier_cash.read') && (
            <Link to="/courier-cash" activeProps={{ className: 'font-semibold' }}>
              Courier cash
            </Link>
          )}
          {hasPermission(profile, 'policies.read') && (
            <Link to="/policies" activeProps={{ className: 'font-semibold' }}>
              Policies
            </Link>
          )}
          {hasPermission(profile, 'geo.manage') && (
            <Link to="/geo" activeProps={{ className: 'font-semibold' }}>
              Geography
            </Link>
          )}
          {hasPermission(profile, 'roles.platform.manage') && (
            <Link to="/staff" activeProps={{ className: 'font-semibold' }}>
              Staff
            </Link>
          )}
          <span className="ml-auto text-slate-500" data-testid="signed-in-as">
            {profile.displayName} ({profile.email})
          </span>
          <Button
            variant="ghost"
            onClick={async () => {
              await logoutFn();
              await navigate({ to: '/login' });
            }}
          >
            Sign out
          </Button>
        </nav>
      </header>
      <main className="mx-auto max-w-5xl px-4 py-8">
        <Outlet />
      </main>
    </div>
  );
}
