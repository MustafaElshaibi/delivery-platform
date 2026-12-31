import type { LinkProps } from '@tanstack/react-router';
import type { IconName } from '../components/icon';
import type { Messages } from '../i18n/messages.en';
import { hasPermission } from './permissions';

type Profile = { permissions: string[] };

export interface MenuPage {
  to: NonNullable<LinkProps['to']>;
  label: (t: Messages) => string;
  /** Only in the groups that are always open. */
  icon?: IconName;
  /** All of these are needed to see the link. */
  all?: string[];
  /** One of these is enough. */
  any?: string[];
}

export interface MenuGroup {
  title: keyof Messages['nav']['groups'] | null;
  /** Closed until it is opened or holds the current page: set once, seldom visited. */
  folded?: boolean;
  icon?: IconName;
  pages: MenuPage[];
}

/** Every link of the menu: daily work first, what is set up once last. */
export const MENU: MenuGroup[] = [
  {
    title: null,
    pages: [
      { to: '/', icon: 'home', label: (t) => t.nav.overview },
      { to: '/insights', icon: 'chart', label: (t) => t.insights.nav, all: ['insights.read'] },
    ],
  },
  {
    title: 'operations',
    pages: [
      { to: '/orders', icon: 'receipt', label: (t) => t.nav.orders, all: ['orders.read'] },
      {
        to: '/deliveries',
        icon: 'bag',
        label: (t) => t.nav.deliveries,
        all: ['deliveries.manage'],
      },
      {
        to: '/live-map',
        icon: 'map',
        label: (t) => t.liveMap.nav,
        all: ['deliveries.manage', 'couriers.manage'],
      },
      { to: '/support', icon: 'chat', label: (t) => t.nav.support, all: ['support.read'] },
      { to: '/reviews', icon: 'star', label: (t) => t.nav.reviews, all: ['reviews.read'] },
    ],
  },
  {
    title: 'people',
    pages: [
      { to: '/customers', icon: 'user', label: (t) => t.nav.customers, all: ['users.read'] },
      { to: '/merchants', icon: 'store', label: (t) => t.nav.merchants, all: ['merchants.manage'] },
      {
        to: '/applications',
        icon: 'file',
        label: (t) => t.nav.applications,
        all: ['merchants.manage'],
      },
      { to: '/couriers', icon: 'bike', label: (t) => t.nav.couriers, all: ['couriers.manage'] },
      {
        to: '/courier-directory',
        icon: 'search',
        label: (t) => t.nav.courierDirectory,
        all: ['deliveries.manage', 'courier_cash.read'],
      },
    ],
  },
  {
    title: 'money',
    pages: [
      {
        to: '/finance',
        icon: 'cash',
        label: (t) => t.finance.nav,
        any: ['settlements.read', 'accounting.read', 'payments.read', 'payments.outgoing.hold'],
      },
      {
        to: '/courier-cash',
        icon: 'bike',
        label: (t) => t.nav.courierCash,
        all: ['courier_cash.read'],
      },
      {
        to: '/cash-reconciliation',
        icon: 'check',
        label: (t) => t.nav.reconciliation,
        all: ['courier_cash.read'],
      },
      {
        to: '/compensation',
        icon: 'alert',
        label: (t) => t.nav.compensation,
        all: ['compensation.read'],
      },
      {
        to: '/courier-additions',
        icon: 'plus',
        label: (t) => t.nav.additions,
        all: ['courier.pay.read'],
      },
      { to: '/accounting', icon: 'file', label: (t) => t.nav.accounting, all: ['accounting.read'] },
      {
        to: '/ledger-reports',
        icon: 'chart',
        label: (t) => t.nav.ledgerReports,
        all: ['accounting.read'],
      },
    ],
  },
  {
    title: 'offers',
    pages: [
      {
        to: '/promo-codes',
        icon: 'tag',
        label: (t) => t.promotions.nav.codes,
        all: ['promotions.read'],
      },
      {
        to: '/store-offers',
        icon: 'store',
        label: (t) => t.promotions.nav.offers,
        all: ['promotions.read'],
      },
      { to: '/banners', icon: 'info', label: (t) => t.banners.nav, all: ['banners.manage'] },
    ],
  },
  {
    title: 'setup',
    icon: 'filter',
    folded: true,
    pages: [
      { to: '/delivery-fees', label: (t) => t.nav.deliveryFees, all: ['pricing.manage'] },
      { to: '/commission', label: (t) => t.nav.commission, all: ['pricing.manage'] },
      { to: '/courier-pay', label: (t) => t.nav.courierPay, all: ['policies.read'] },
      { to: '/policies', label: (t) => t.nav.policies, all: ['policies.read'] },
      { to: '/store-types', label: (t) => t.nav.storeTypes, all: ['store_types.manage'] },
      { to: '/geo', label: (t) => t.nav.geography, all: ['geo.manage'] },
      { to: '/maps', label: (t) => t.nav.maps, all: ['maps.manage'] },
      { to: '/branding', label: (t) => t.nav.branding, all: ['branding.manage'] },
      { to: '/report-design', label: (t) => t.reportDesign.nav, all: ['branding.manage'] },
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
    icon: 'team',
    folded: true,
    pages: [
      { to: '/users', label: (t) => t.nav.users },
      { to: '/staff', label: (t) => t.nav.staff, all: ['roles.platform.manage'] },
      { to: '/audit-log', label: (t) => t.nav.auditLog, all: ['audit.read'] },
      { to: '/storage', label: (t) => t.storage.title, all: ['audit.read'] },
      { to: '/retention', label: (t) => t.nav.retention, all: ['retention.read'] },
      { to: '/failed-jobs', label: (t) => t.nav.failedJobs, all: ['operations.failed_jobs'] },
      { to: '/account', label: (t) => t.account.title },
    ],
  },
];

export interface FinanceGroup {
  title: keyof Messages['overview']['financeTabs'];
  pages: MenuPage[];
}

const BOOKS = ['accounting.read'];
const SETTLE = ['settlements.read'];
const PAYMENTS = ['payments.read'];

/** The pages of finance, by whose money they are about. The last two live outside /finance. */
export const FINANCE_TABS: FinanceGroup[] = [
  {
    title: 'summary',
    pages: [
      {
        to: '/finance/overview',
        label: (t) => t.finance.tabs.overview,
        any: [...SETTLE, ...BOOKS],
      },
      { to: '/finance/reports', label: (t) => t.finance.tabs.reports, any: [...SETTLE, ...BOOKS] },
    ],
  },
  {
    title: 'customers',
    pages: [
      { to: '/finance/refunds', label: (t) => t.refunds.tabs.refunds, all: PAYMENTS },
      { to: '/finance/claims', label: (t) => t.claims.tab, all: PAYMENTS },
      { to: '/finance/payment-cases', label: (t) => t.refunds.tabs.cases, all: PAYMENTS },
    ],
  },
  {
    title: 'stores',
    pages: [
      { to: '/finance/statements', label: (t) => t.finance.tabs.statements, all: SETTLE },
      { to: '/finance/payouts', label: (t) => t.finance.tabs.payouts, all: SETTLE },
      { to: '/finance/cases', label: (t) => t.finance.tabs.cases, all: SETTLE },
      { to: '/finance/destinations', label: (t) => t.finance.tabs.destinations, all: SETTLE },
      { to: '/finance/collections', label: (t) => t.finance.tabs.collections, all: SETTLE },
      { to: '/finance/store-debts', label: (t) => t.finance.tabs.storeDebts, all: SETTLE },
      {
        to: '/finance/outgoing-money',
        label: (t) => t.outgoing.tab,
        all: ['payments.outgoing.hold'],
      },
    ],
  },
  {
    title: 'books',
    pages: [
      { to: '/finance/adjustments', label: (t) => t.finance.tabs.adjustments, all: BOOKS },
      { to: '/finance/office-cash', label: (t) => t.officeCash.tab, all: BOOKS },
      { to: '/finance/posting-rules', label: (t) => t.finance.tabs.postingRules, all: BOOKS },
      { to: '/accounting', label: (t) => t.finance.tabs.accounting, all: BOOKS },
      { to: '/ledger-reports', label: (t) => t.finance.tabs.ledger, all: BOOKS },
    ],
  },
];

/** Navigation only: the pages and the API check the permission again. */
export const mayOpen = (profile: Profile, { all, any }: MenuPage) =>
  (all ?? []).every((p) => hasPermission(profile, p)) &&
  (!any || any.some((p) => hasPermission(profile, p)));

/** The groups with the pages this person may open; a group left empty is gone. */
export const groupsFor = <G extends { pages: MenuPage[] }>(groups: G[], profile: Profile): G[] =>
  groups
    .map((group) => ({ ...group, pages: group.pages.filter((page) => mayOpen(profile, page)) }))
    .filter((group) => group.pages.length > 0);

const holds = (page: MenuPage, path: string) =>
  page.to === '/' ? path === '/' : path === page.to || path.startsWith(`${page.to}/`);

/** Whether a group of the menu holds the page at `path`. */
export const holdsPath = (group: { pages: MenuPage[] }, path: string) =>
  group.pages.some((page) => holds(page, path));

/** The name of the page at `path`, a record's page included: the longest link that leads to it. */
export function pageName(t: Messages, path: string): string | undefined {
  const page = [...MENU, ...FINANCE_TABS]
    .flatMap((group) => group.pages)
    .filter((p) => holds(p, path))
    .sort((a, b) => b.to.length - a.to.length)[0];
  return page?.label(t);
}
