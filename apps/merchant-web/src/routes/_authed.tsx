import { createFileRoute, Link, Outlet, redirect } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useRef } from 'react';
import { BrandMark } from '../components/brand-mark';
import { Icon } from '../components/icon';
import { PageProgress } from '../components/page-progress';
import { SideNav } from '../components/side-nav';
import { StepUpDialog } from '../components/step-up-dialog';
import { WaitingOrdersAlert } from '../components/waiting-orders-alert';
import { Button } from '../components/ui';
import { LanguageSwitch, useT } from '../i18n/i18n';
import { nextStepFor } from '../lib/auth-flow';
import { LiveProvider } from '../lib/live';
import { useTableCards } from '../lib/table-cards';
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
  component: AuthedPage,
});

/** One live connection for every page, and the alert for unanswered orders on each. */
function AuthedPage() {
  return (
    <LiveProvider>
      <AuthedLayout />
    </LiveProvider>
  );
}

function AuthedLayout() {
  const t = useT();
  const { profile } = Route.useRouteContext();
  const logoutFn = useServerFn(logout);
  const page = useRef<HTMLElement>(null);
  useTableCards(page);
  return (
    // A sidebar beside the page; a rail on a tablet, and a bar at the bottom on a phone.
    <div className="min-h-dvh pb-20 md:ps-24 md:pb-0 lg:ps-64 print:p-0">
      <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-border bg-surface px-4 sm:px-6 md:-ms-24 lg:-ms-64">
        <BrandMark />
        <span
          className="ws-body-sm ws-muted ms-auto hidden truncate lg:block"
          data-testid="signed-in-as"
        >
          {profile.displayName} (<bdi>{profile.email}</bdi>)
        </span>
        <span className="ms-auto flex flex-none items-center lg:ms-2">
          <LanguageSwitch />
          <Button
            variant="quiet"
            size="sm"
            onClick={async () => {
              // A full page load, so nothing read in this session stays in memory (ASVS 14.3.1),
              // also when the server could not be reached.
              await logoutFn().finally(() => window.location.assign('/login'));
            }}
          >
            {t.common.signOut}
          </Button>
        </span>
      </header>
      <aside className="fixed start-0 top-16 bottom-0 z-10 hidden w-64 overflow-y-auto border-e border-border bg-surface lg:block print:hidden">
        <SideNav />
      </aside>
      <nav
        aria-label={t.shell.pages}
        className="fixed inset-x-0 bottom-0 z-20 grid grid-cols-3 gap-1 border-t border-border bg-surface px-2 py-1 md:inset-x-auto md:start-0 md:top-16 md:w-24 md:auto-rows-min md:grid-cols-1 md:border-e md:border-t-0 md:py-4 lg:hidden"
      >
        <Link to="/" className="nav-item" activeOptions={{ exact: true }}>
          <Icon name="store" />
          {t.shell.myBranches}
        </Link>
        <Link to="/support" search={{}} className="nav-item">
          <Icon name="chat" />
          {t.support.link}
        </Link>
        <Link to="/account" className="nav-item">
          <Icon name="user" />
          {t.account.title}
        </Link>
      </nav>
      <PageProgress />
      <StepUpDialog />
      <WaitingOrdersAlert />
      {/* The order board uses the whole width; everything else keeps a readable one. */}
      <main
        ref={page}
        className="mx-auto max-w-6xl px-4 py-6 has-data-wide:max-w-none sm:px-6 sm:py-8"
      >
        <Outlet />
      </main>
    </div>
  );
}
