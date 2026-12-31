import type { LinkProps } from '@tanstack/react-router';
import type { IconName } from '../components/icon';
import type { Messages } from '../i18n/messages.en';
import type { Capability, MembershipView, StoreView } from './branch';

export interface Section {
  to: NonNullable<LinkProps['to']>;
  label: string;
  icon: IconName;
  /** Only this page, not the ones below it. */
  exact?: boolean;
}

type Can = (capability: Capability) => boolean;

/**
 * The pages of one branch this member may open: the sidebar and, on a small screen, the tabs.
 * What to show only; the API checks the capability again.
 */
export function branchSections(
  t: Messages,
  store: Pick<StoreView, 'inventoryMode'>,
  can: Can,
): Section[] {
  const sections: (Section | false)[] = [
    can('orders.handle') && {
      to: '/stores/$storeId/orders',
      label: t.branch.orders,
      icon: 'receipt',
    },
    { to: '/stores/$storeId', label: t.branch.branchAndHours, icon: 'clock', exact: true },
    can('sales.view') && { to: '/stores/$storeId/sales', label: t.sales.tab, icon: 'chart' },
    can('reviews.view') && {
      to: '/stores/$storeId/reviews',
      label: t.branch.reviews,
      icon: 'star',
    },
    can('orders.handle') && {
      to: '/stores/$storeId/claims',
      label: t.claims.tab,
      icon: 'alert',
    },
    can('offers.manage') && { to: '/stores/$storeId/offers', label: t.offers.tab, icon: 'tag' },
    { to: '/stores/$storeId/catalog', label: t.branch.menu, icon: 'pot' },
    store.inventoryMode === 'TRACKED' && {
      to: '/stores/$storeId/stock',
      label: t.branch.stock,
      icon: 'box',
    },
  ];
  return sections.filter((s) => s !== false);
}

/** The pages of a whole merchant this member may open. */
export function merchantSections(
  t: Messages,
  { role, capabilities }: Pick<MembershipView, 'role' | 'capabilities'>,
): Section[] {
  const sections: (Section | false)[] = [
    capabilities.includes('settlements.view') && {
      to: '/settlements/$merchantId',
      label: t.settlements.link,
      icon: 'cash',
    },
    capabilities.includes('couriers.manage') && {
      to: '/couriers/$merchantId',
      label: t.couriers.link,
      icon: 'bike',
    },
    capabilities.includes('members.manage') && {
      to: '/team/$merchantId',
      label: t.home.team,
      icon: 'team',
    },
    role === 'OWNER' && {
      to: '/documents/$merchantId',
      label: t.home.documents,
      icon: 'file',
    },
  ];
  return sections.filter((s) => s !== false);
}

export interface Place {
  membership: MembershipView;
  /** Null for a merchant without branches. */
  store: StoreView | null;
}

/**
 * What the sidebar is about: the branch or the merchant of the open page, else the branch seen
 * last, else the first one.
 */
export function placeOf(
  memberships: readonly MembershipView[],
  open: { storeId?: string | undefined; merchantId?: string | undefined },
  last: string | null,
): Place | null {
  const places = memberships.flatMap((membership): Place[] =>
    membership.stores.length > 0
      ? membership.stores.map((store) => ({ membership, store }))
      : [{ membership, store: null }],
  );
  const of = (id: string | null | undefined) => id && places.find((p) => p.store?.id === id);
  if (open.storeId) return of(open.storeId) || null;
  const seen = of(last);
  if (open.merchantId) {
    if (seen && seen.membership.merchantId === open.merchantId) return seen;
    return places.find((p) => p.membership.merchantId === open.merchantId) ?? null;
  }
  return seen || (places[0] ?? null);
}
