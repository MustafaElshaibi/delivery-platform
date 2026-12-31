import { appName, WASSEL_BRANDING } from '@dp/api-client';
import { createFileRoute, Outlet, redirect, useLocation } from '@tanstack/react-router';
import { useServerFn } from '@tanstack/react-start';
import { useCallback, useRef, useState } from 'react';
import { BrandMark } from '../components/brand-mark';
import { ConnectionBanner } from '../components/connection-banner';
import { Dialog } from '../components/dialog';
import { Icon } from '../components/icon';
import { PageFinder, useFinderKey } from '../components/page-finder';
import { PageProgress } from '../components/page-progress';
import { SideNav } from '../components/side-nav';
import { StepUpDialog } from '../components/step-up-dialog';
import { Button } from '../components/ui';
import { useAttended } from '../components/use-attended';
import { useOverview } from '../components/use-overview';
import { LanguageSwitch, messagesFor, useT } from '../i18n/i18n';
import { nextStepFor } from '../lib/auth-flow';
import { APP } from '../lib/branding';
import { pageName } from '../lib/menu';
import { useTableCards } from '../lib/table-cards';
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
  // Each browser tab says which page it holds; staff keep several open side by side.
  head: ({ matches, match }) => {
    const locale = match.context.locale;
    const name = appName(matches[0]?.loaderData ?? WASSEL_BRANDING, APP, locale);
    const t = messagesFor(locale);
    const path = matches.at(-1)?.pathname ?? '/';
    const parts = [pageName(t, path), path.startsWith('/finance/') && t.finance.nav, name];
    return { meta: [{ title: parts.filter(Boolean).join(' · ') }] };
  },
  component: AuthedLayout,
});

function AuthedLayout() {
  const t = useT();
  const { profile } = Route.useRouteContext();
  const logoutFn = useServerFn(logout);
  const hydrated = useHydrated();
  const [menuOpen, setMenuOpen] = useState(false);
  const [finding, setFinding] = useState(false);
  const openFinder = useCallback(() => setFinding(true), []);
  useFinderKey(openFinder);
  // The overview itself keeps its numbers fresh, as it always did; the menu only while in use.
  const attended = useAttended();
  const onOverview = useLocation({ select: (l) => l.pathname === '/' });
  const overview = useOverview(profile, attended || onOverview);
  const work = overview.data?.ok ? overview.data.value.work : [];
  // The live map uses the whole window; every other page keeps a readable width.
  const wide = useLocation({ select: (l) => l.pathname === '/live-map' });
  const page = useRef<HTMLElement>(null);
  useTableCards(page);
  const signOut = (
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
  );
  return (
    <div className="min-h-dvh lg:ps-64 print:ps-0">
      <a
        href="#page"
        className="ws-btn ws-btn--sm fixed start-4 top-3 z-30 not-focus:sr-only print:hidden"
      >
        {t.overview.skip}
      </a>
      <header className="sticky top-0 z-20 flex h-16 items-center gap-2 border-b border-border bg-surface px-4 sm:px-6 lg:-ms-64 print:hidden">
        <button
          type="button"
          className="ws-icon-btn -ms-2 lg:hidden"
          aria-label={t.nav.menu}
          aria-haspopup="dialog"
          disabled={!hydrated}
          onClick={() => setMenuOpen(true)}
        >
          <Icon name="menu" />
        </button>
        <BrandMark />
        <span
          className="ws-body-sm ws-muted ms-auto hidden truncate md:block"
          data-testid="signed-in-as"
        >
          {profile.displayName} (<bdi>{profile.email}</bdi>)
        </span>
        <button
          type="button"
          className="ws-icon-btn ms-auto -me-2 sm:hidden"
          aria-label={t.overview.finder.title}
          aria-haspopup="dialog"
          disabled={!hydrated}
          onClick={openFinder}
        >
          <Icon name="search" />
        </button>
        {/* On a phone these are in the menu: the bar keeps room for the name. */}
        <span className="ms-auto hidden flex-none items-center sm:flex md:ms-2">
          <Button
            variant="quiet"
            size="sm"
            // On a small screen it is in the menu: the bar has no room for it.
            className="hidden md:inline-flex"
            aria-haspopup="dialog"
            aria-keyshortcuts="Control+K Meta+K"
            title="Ctrl+K"
            disabled={!hydrated}
            onClick={openFinder}
          >
            {t.overview.finder.open}
          </Button>
          <LanguageSwitch />
          {signOut}
        </span>
      </header>
      <aside className="fixed start-0 top-16 bottom-0 z-10 hidden w-64 overflow-y-auto border-e border-border bg-surface lg:block print:hidden">
        <SideNav profile={profile} work={work} />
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
          <div className="px-3 pt-4">
            <Button
              variant="soft"
              className="w-full"
              onClick={() => {
                setMenuOpen(false);
                setFinding(true);
              }}
            >
              {t.overview.finder.open}
            </Button>
          </div>
          <SideNav profile={profile} work={work} onChoose={() => setMenuOpen(false)} />
          <div className="flex items-center justify-between border-t border-border px-3 py-3 sm:hidden">
            <LanguageSwitch />
            {signOut}
          </div>
        </Dialog>
      )}
      {finding && <PageFinder profile={profile} onClose={() => setFinding(false)} />}
      <PageProgress />
      <StepUpDialog />
      <main
        id="page"
        ref={page}
        tabIndex={-1}
        className={`mx-auto scroll-mt-16 px-4 py-6 outline-none sm:px-6 ${wide ? '' : 'max-w-6xl sm:py-8'}`}
      >
        <ConnectionBanner />
        <Outlet />
      </main>
    </div>
  );
}
