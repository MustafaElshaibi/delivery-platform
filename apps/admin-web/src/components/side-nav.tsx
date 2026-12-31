import { Link, useLocation } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useT } from '../i18n/i18n';
import { groupsFor, holdsPath, MENU, type MenuPage } from '../lib/menu';
import { type StaffWork, waitingAt } from '../lib/staff-work';
import { Icon } from './icon';
import { WaitingCount } from './waiting-count';

/**
 * Every page this person may open, grouped by the work it belongs to (lib/menu.ts), with the
 * number of things waiting there. The groups that are set up once stay folded.
 */
export function SideNav({
  profile,
  work = [],
  onChoose,
}: {
  profile: { permissions: string[] };
  work?: readonly StaffWork[];
  /** Called when a page is chosen, to close the menu it is shown in. */
  onChoose?: () => void;
}) {
  const t = useT();
  const { pathname } = useLocation();
  const nav = useRef<HTMLElement>(null);
  // The list can be longer than the screen: start with the current page in sight.
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const links = (pages: MenuPage[]) => (
    <ul>
      {pages.map((page) => {
        const count = waitingAt(work, page.to);
        return (
          <li key={page.to} className="relative">
            <Link
              to={page.to}
              className={`side-link ${count ? 'pe-14' : ''}`}
              activeOptions={{ exact: page.to === '/' }}
              onClick={onChoose}
            >
              {page.icon && <Icon name={page.icon} />}
              {page.label(t)}
            </Link>
            {/* Beside the link, not in it: the link keeps the page's name as its own. */}
            <WaitingCount
              count={count}
              className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2"
            />
          </li>
        );
      })}
    </ul>
  );
  return (
    <nav ref={nav} aria-label={t.nav.pages} className="space-y-4 px-3 py-4">
      {groupsFor(MENU, profile).map((group) =>
        group.folded && group.title ? (
          <details
            key={group.title}
            className="side-group"
            // Opens with the page it holds, and folds again when that page is left.
            open={holdsPath(group, pathname) || undefined}
          >
            <summary className="side-group__title">
              {group.icon && <Icon name={group.icon} />}
              {t.nav.groups[group.title]}
              <WaitingCount
                count={group.pages.reduce((sum, page) => sum + waitingAt(work, page.to), 0)}
                className="side-group__count"
              />
              <Icon name="chevron" small className="side-group__chevron" />
            </summary>
            <div className="ps-8">{links(group.pages)}</div>
          </details>
        ) : (
          <div key={group.title ?? 'home'}>
            {group.title && (
              <p className="ws-caption ws-muted mb-1 px-3">{t.nav.groups[group.title]}</p>
            )}
            {links(group.pages)}
          </div>
        ),
      )}
    </nav>
  );
}
