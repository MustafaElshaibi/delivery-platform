import { Link, type LinkProps } from '@tanstack/react-router';
import { useEffect, useRef } from 'react';
import { useT } from '../i18n/i18n';
import type { Messages } from '../i18n/messages.en';
import { hasPermission } from '../lib/permissions';

interface Page {
  to: NonNullable<LinkProps['to']>;
  label: (t: Messages) => string;
  /** All of these are needed to see the link. */
  all?: string[];
  /** One of these is enough. */
  any?: string[];
}

const GROUPS: { title: keyof Messages['nav']['groups'] | null; pages: Page[] }[] = [
  { title: null, pages: [{ to: '/', label: (t) => t.nav.overview }] },
  {
    title: 'operations',
    pages: [
      { to: '/orders', label: (t) => t.nav.orders, all: ['orders.read'] },
      { to: '/deliveries', label: (t) => t.nav.deliveries, all: ['deliveries.manage'] },
      {
        to: '/live-map',
        label: (t) => t.liveMap.nav,
        all: ['deliveries.manage', 'couriers.manage'],
      },
      { to: '/support', label: (t) => t.nav.support, all: ['support.read'] },
      { to: '/reviews', label: (t) => t.nav.reviews, all: ['reviews.read'] },
    ],
  },
  {
    title: 'people',
    pages: [
      { to: '/merchants', label: (t) => t.nav.merchants, all: ['merchants.manage'] },
      { to: '/applications', label: (t) => t.nav.applications, all: ['merchants.manage'] },
      { to: '/store-types', label: (t) => t.nav.storeTypes, all: ['store_types.manage'] },
      { to: '/couriers', label: (t) => t.nav.couriers, all: ['couriers.manage'] },
      {
        to: '/courier-directory',
        label: (t) => t.nav.courierDirectory,
        all: ['deliveries.manage', 'courier_cash.read'],
      },
      { to: '/customers', label: (t) => t.nav.customers, all: ['users.read'] },
    ],
  },
  {
    title: 'money',
    pages: [
      {
        to: '/finance',
        label: (t) => t.finance.nav,
        any: ['settlements.read', 'accounting.read', 'payments.read', 'payments.outgoing.hold'],
      },
      { to: '/courier-cash', label: (t) => t.nav.courierCash, all: ['courier_cash.read'] },
      {
        to: '/cash-reconciliation',
        label: (t) => t.nav.reconciliation,
        all: ['courier_cash.read'],
      },
      { to: '/compensation', label: (t) => t.nav.compensation, all: ['compensation.read'] },
      { to: '/courier-additions', label: (t) => t.nav.additions, all: ['courier.pay.read'] },
      { to: '/accounting', label: (t) => t.nav.accounting, all: ['accounting.read'] },
      { to: '/ledger-reports', label: (t) => t.nav.ledgerReports, all: ['accounting.read'] },
    ],
  },
  {
    title: 'offers',
    pages: [
      { to: '/promo-codes', label: (t) => t.promotions.nav.codes, all: ['promotions.read'] },
      { to: '/store-offers', label: (t) => t.promotions.nav.offers, all: ['promotions.read'] },
      { to: '/banners', label: (t) => t.banners.nav, all: ['banners.manage'] },
    ],
  },
  {
    title: 'rules',
    pages: [
      { to: '/delivery-fees', label: (t) => t.nav.deliveryFees, all: ['pricing.manage'] },
      { to: '/commission', label: (t) => t.nav.commission, all: ['pricing.manage'] },
      { to: '/courier-pay', label: (t) => t.nav.courierPay, all: ['policies.read'] },
      { to: '/policies', label: (t) => t.nav.policies, all: ['policies.read'] },
    ],
  },
  {
    title: 'platform',
    pages: [
      { to: '/geo', label: (t) => t.nav.geography, all: ['geo.manage'] },
      { to: '/maps', label: (t) => t.nav.maps, all: ['maps.manage'] },
      { to: '/branding', label: (t) => t.nav.branding, all: ['branding.manage'] },
      { to: '/communications', label: (t) => t.nav.communications, all: ['communications.manage'] },
      {
        to: '/notification-templates',
        label: (t) => t.nav.notificationTemplates,
        all: ['notifications.templates.read'],
      },
      {
        to: '/payment-providers',
        label: (t) => t.nav.paymentProviders,
        all: ['payments.providers.read'],
      },
    ],
  },
  {
    title: 'administration',
    pages: [
      { to: '/users', label: (t) => t.nav.users },
      { to: '/staff', label: (t) => t.nav.staff, all: ['roles.platform.manage'] },
      { to: '/audit-log', label: (t) => t.nav.auditLog, all: ['audit.read'] },
      { to: '/retention', label: (t) => t.nav.retention, all: ['retention.read'] },
      { to: '/failed-jobs', label: (t) => t.nav.failedJobs, all: ['operations.failed_jobs'] },
      { to: '/account', label: (t) => t.account.title },
    ],
  },
];

/**
 * Every page this person may open, grouped by the work it belongs to. Navigation only: the pages
 * and the API check the permission again.
 */
export function SideNav({
  profile,
  onChoose,
}: {
  profile: { permissions: string[] };
  /** Called when a page is chosen, to close the menu it is shown in. */
  onChoose?: () => void;
}) {
  const t = useT();
  const nav = useRef<HTMLElement>(null);
  // The list is longer than a screen: start with the current page in sight.
  useEffect(() => {
    nav.current?.querySelector('[aria-current]')?.scrollIntoView({ block: 'nearest' });
  }, []);
  const may = ({ all, any }: Page) =>
    (all ?? []).every((p) => hasPermission(profile, p)) &&
    (!any || any.some((p) => hasPermission(profile, p)));
  return (
    <nav ref={nav} aria-label={t.nav.pages} className="space-y-5 px-3 py-4">
      {GROUPS.map(({ title, pages }) => ({ title, pages: pages.filter(may) }))
        .filter(({ pages }) => pages.length > 0)
        .map(({ title, pages }) => (
          <div key={title ?? 'home'}>
            {title && <p className="ws-caption ws-muted mb-1 px-3">{t.nav.groups[title]}</p>}
            <ul>
              {pages.map((page) => (
                <li key={page.to}>
                  <Link
                    to={page.to}
                    className="side-link"
                    activeOptions={{ exact: page.to === '/' }}
                    onClick={onChoose}
                  >
                    {page.label(t)}
                  </Link>
                </li>
              ))}
            </ul>
          </div>
        ))}
    </nav>
  );
}
