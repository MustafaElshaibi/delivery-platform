import { Link, useNavigate, useParams } from '@tanstack/react-router';
import { useEffect, useState } from 'react';
import { useLocale, useT } from '../i18n/i18n';
import { type StoreView, useMemberships } from '../lib/branch';
import {
  branchSections,
  merchantSections,
  type Place,
  placeOf,
  type Section,
} from '../lib/branch-sections';
import { storeTile } from '../lib/store-tile';
import { Icon } from './icon';
import { WaitingCount } from './waiting-count';
import { useWaitingByBranch } from './waiting-orders-alert';

const LAST = 'dp:last-branch';

/** The branch or merchant the sidebar is about (lib/branch-sections.ts); null until known. */
export function usePlace(): Place | null {
  const { storeId, merchantId } = useParams({ strict: false });
  const memberships = useMemberships();
  const [last, setLast] = useState<string | null>(null);
  useEffect(() => {
    if (storeId) localStorage.setItem(LAST, storeId);
    setLast(storeId ?? localStorage.getItem(LAST));
  }, [storeId]);
  return memberships.data?.ok
    ? placeOf(memberships.data.value, { storeId, merchantId }, last)
    : null;
}

export const storeName = (store: StoreView, locale: string) =>
  (locale === 'ar' && store.nameAr) || store.name;

/**
 * The pages of the portal beside the page, on a wide screen: the open branch with its sections,
 * the merchant it belongs to, and the member's own pages. A small screen has the bar at the
 * bottom and the tabs of the branch instead.
 */
export function SideNav() {
  const t = useT();
  const place = usePlace();
  const waiting = useWaitingByBranch();
  return (
    <div className="space-y-5 px-3 py-4">
      {place?.store && <BranchSwitch store={place.store} />}
      {place?.store && (
        <nav aria-label={t.branch.sections}>
          <Sections
            sections={branchSections(t, place.store, (c) =>
              place.membership.capabilities.includes(c),
            )}
            params={{ storeId: place.store.id }}
            waiting={waiting.get(place.store.id) ?? 0}
          />
        </nav>
      )}
      {place && merchantSections(t, place.membership).length > 0 && (
        <nav aria-label={t.shell.merchantPages(place.membership.merchantName)}>
          <p className="mb-1 truncate px-3 ws-caption ws-muted">{place.membership.merchantName}</p>
          <Sections
            sections={merchantSections(t, place.membership)}
            params={{ merchantId: place.membership.merchantId }}
          />
        </nav>
      )}
      <nav aria-label={t.shell.pages} className="border-t border-border pt-4">
        <Sections
          sections={[
            { to: '/', label: t.shell.myBranches, icon: 'home', exact: true },
            { to: '/support', label: t.support.link, icon: 'chat' },
            { to: '/account', label: t.account.title, icon: 'user' },
          ]}
        />
      </nav>
    </div>
  );
}

function Sections({
  sections,
  params = {},
  waiting = 0,
}: {
  sections: Section[];
  params?: Record<string, string>;
  /** Orders that wait for an answer, beside the link to them. */
  waiting?: number;
}) {
  return (
    <ul>
      {sections.map(({ to, label, icon, exact = false }) => {
        const count = to.endsWith('/orders') ? waiting : 0;
        return (
          <li key={to} className="relative">
            <Link
              to={to}
              params={params as never}
              className={`side-link ${count ? 'pe-14' : ''}`}
              activeOptions={{ exact, includeSearch: false }}
            >
              <Icon name={icon} />
              {label}
            </Link>
            <WaitingCount
              count={count}
              className="pointer-events-none absolute end-3 top-1/2 -translate-y-1/2"
            />
          </li>
        );
      })}
    </ul>
  );
}

/** Which branch the sidebar is about; with several, a list to go to another one. */
function BranchSwitch({ store }: { store: StoreView }) {
  const t = useT();
  const locale = useLocale();
  const navigate = useNavigate();
  const memberships = useMemberships();
  const groups = memberships.data?.ok ? memberships.data.value : [];
  const several = groups.flatMap((m) => m.stores).length > 1;
  const tile = storeTile(store.type.icon);
  return (
    <div className="flex items-center gap-3 rounded-card bg-surface-sunken p-2">
      <span
        aria-hidden
        className={`ws-tile size-11 flex-none text-deep dark:text-on-accent ${tile.tile}`}
      >
        <Icon name={tile.icon} />
      </span>
      <div className="min-w-0 flex-1">
        {several ? (
          <select
            aria-label={t.shell.switchBranch}
            data-testid="switch-branch"
            className="min-h-7 w-full cursor-pointer truncate bg-transparent ws-label"
            value={store.id}
            onChange={(e) =>
              void navigate({ to: '/stores/$storeId', params: { storeId: e.target.value } })
            }
          >
            {groups
              .filter((m) => m.stores.length > 0)
              .map((m) => (
                <optgroup key={m.merchantId} label={m.merchantName}>
                  {m.stores.map((s) => (
                    <option key={s.id} value={s.id}>
                      {storeName(s, locale)}
                    </option>
                  ))}
                </optgroup>
              ))}
          </select>
        ) : (
          <p className="truncate ws-label" title={storeName(store, locale)}>
            {storeName(store, locale)}
          </p>
        )}
        <p className="flex items-center gap-1.5 ws-caption ws-muted">
          <span
            aria-hidden
            className={`size-2 rounded-full ${store.openNow.open ? 'bg-success' : 'bg-warning'}`}
          />
          {t.openReason[store.openNow.reason] ?? store.openNow.reason}
        </p>
      </div>
    </div>
  );
}
