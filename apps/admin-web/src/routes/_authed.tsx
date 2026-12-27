import { createFileRoute, Outlet, redirect, useLocation } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useState } from 'react';
import { BrandMark } from '../components/brand-mark';
import { Dialog } from '../components/dialog';
import { Icon } from '../components/icon';
import { SideNav } from '../components/side-nav';
import { StepUpDialog } from '../components/step-up-dialog';
import { Button } from '../components/ui';
import { LanguageSwitch, useT } from '../i18n/i18n';
import { nextStepFor } from '../lib/auth-flow';
import { useHydrated } from '../lib/use-hydrated';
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
  const { profile } = Route.useRouteContext();
  const logoutFn = useServerFn(logout);
  const hydrated = useHydrated();
  const [menuOpen, setMenuOpen] = useState(false);
  // The live map uses the whole window; every other page keeps a readable width.
  const wide = useLocation({ select: (l) => l.pathname === '/live-map' });
  return (
    <div className="min-h-dvh lg:ps-64 print:ps-0">
      <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-border bg-surface px-4 sm:px-6 lg:-ms-64 print:hidden">
        <Button
          variant="quiet"
          size="sm"
          className="-ms-3 lg:hidden"
          aria-haspopup="dialog"
          disabled={!hydrated}
          onClick={() => setMenuOpen(true)}
        >
          {t.nav.menu}
        </Button>
        <BrandMark />
        <span
          className="ws-body-sm ws-muted ms-auto hidden truncate md:block"
          data-testid="signed-in-as"
        >
          {profile.displayName} (<bdi>{profile.email}</bdi>)
        </span>
        <span className="ms-auto flex flex-none items-center md:ms-2">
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
        <SideNav profile={profile} />
      </aside>
      {menuOpen && (
        <Dialog kind="menu" label={t.nav.menu} onClose={() => setMenuOpen(false)}>
          <div className="sticky top-0 flex h-16 items-center justify-between border-b border-border bg-surface ps-6 pe-3">
            <p className="ws-title">{t.nav.menu}</p>
            <button
              type="button"
              className="ws-icon-btn"
              aria-label={t.nav.closeMenu}
              onClick={() => setMenuOpen(false)}
            >
              <Icon name="close" />
            </button>
          </div>
          <SideNav profile={profile} onChoose={() => setMenuOpen(false)} />
        </Dialog>
      )}
      <StepUpDialog />
      <main className={`mx-auto px-4 py-6 sm:px-6 ${wide ? '' : 'max-w-6xl sm:py-8'}`}>
        <Outlet />
      </main>
    </div>
  );
}
