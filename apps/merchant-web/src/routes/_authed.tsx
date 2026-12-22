import { createFileRoute, Link, Outlet, redirect, useNavigate } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { BrandMark } from '../components/brand-mark';
import { StepUpDialog } from '../components/step-up-dialog';
import { Button } from '../components/ui';
import { LanguageSwitch, useT } from '../i18n/i18n';
import { nextStepFor } from '../lib/auth-flow';
import { getAuthState, logout } from '../server/auth.functions';

/**
 * Layout for signed-in merchant members. This guard is navigation UX only: every server function
 * enforces the session itself and the NestJS API enforces membership, branch scope and
 * capabilities on every call.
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
  const { profile } = Route.useRouteContext();
  const navigate = useNavigate();
  const logoutFn = useServerFn(logout);
  return (
    <div className="min-h-screen">
      <header className="border-t-4 border-b border-t-brand-primary border-b-slate-200 bg-white">
        <nav className="mx-auto flex max-w-5xl items-center gap-6 px-4 py-3 text-sm">
          <BrandMark />
          <Link to="/" activeProps={{ className: 'font-semibold' }} activeOptions={{ exact: true }}>
            {t.shell.myBranches}
          </Link>
          <Link to="/support" search={{}} activeProps={{ className: 'font-semibold' }}>
            {t.support.link}
          </Link>
          <Link to="/account" activeProps={{ className: 'font-semibold' }}>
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
