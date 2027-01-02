import type { components } from '@dp/api-client';
import type { LinkProps } from '@tanstack/react-router';
import type { IconName } from '../components/icon';

export type StaffWork = components['schemas']['StaffWorkDto'];
export type WorkKey = StaffWork['key'];

/** The cache entry of the overview and of the menu's numbers. */
export const OVERVIEW_KEY = ['admin-overview'];

/** The headings of the overview, in reading order. */
export const WORK_AREAS = ['orders', 'support', 'joining', 'money', 'system'] as const;
export type WorkArea = (typeof WORK_AREAS)[number];

interface WorkPlace {
  area: WorkArea;
  icon: IconName;
  to: NonNullable<LinkProps['to']>;
  /** Filters that make the page show what was counted. */
  search?: Record<string, string>;
}

/** Where each kind of waiting work is done. */
export const WORK: Record<WorkKey, WorkPlace> = {
  ORDERS_UNANSWERED: { area: 'orders', icon: 'store', to: '/orders' },
  ORDERS_LATE: { area: 'orders', icon: 'clock', to: '/orders' },
  DELIVERIES_NO_COURIER: { area: 'orders', icon: 'bike', to: '/deliveries' },
  DELIVERIES_CODE_LOCKED: { area: 'orders', icon: 'clock', to: '/deliveries' },
  DELIVERIES_FAILED: { area: 'orders', icon: 'alert', to: '/deliveries' },
  TICKETS_UNASSIGNED: {
    area: 'support',
    icon: 'chat',
    to: '/support',
    search: { status: 'OPEN', assignee: 'none', sort: 'queue' },
  },
  TICKETS_MINE: {
    area: 'support',
    icon: 'user',
    to: '/support',
    search: { assignee: 'me', sort: 'queue' },
  },
  STORE_APPLICATIONS: { area: 'joining', icon: 'store', to: '/applications' },
  COURIER_APPLICATIONS: { area: 'joining', icon: 'bike', to: '/couriers' },
  REFUND_REQUESTS: { area: 'money', icon: 'receipt', to: '/finance/refunds' },
  CASH_REFUNDS: { area: 'money', icon: 'cash', to: '/finance/refunds' },
  PAYMENT_CASES: { area: 'money', icon: 'alert', to: '/finance/payment-cases' },
  CASH_DIFFERENCES: { area: 'money', icon: 'cash', to: '/cash-reconciliation' },
  COMPENSATION: { area: 'money', icon: 'receipt', to: '/compensation' },
  COURIER_ADDITIONS: { area: 'money', icon: 'bike', to: '/courier-additions' },
  STATEMENTS: {
    area: 'money',
    icon: 'receipt',
    to: '/finance/statements',
    search: { status: 'PENDING_APPROVAL' },
  },
  PAYOUTS_TO_APPROVE: {
    area: 'money',
    icon: 'cash',
    to: '/finance/payouts',
    search: { status: 'PREPARED' },
  },
  PAYOUTS_TO_SEND: {
    area: 'money',
    icon: 'cash',
    to: '/finance/payouts',
    search: { status: 'APPROVED' },
  },
  PAYOUT_CASES: { area: 'money', icon: 'alert', to: '/finance/cases' },
  PAYOUT_DESTINATIONS: { area: 'money', icon: 'check', to: '/finance/destinations' },
  COLLECTIONS: {
    area: 'money',
    icon: 'cash',
    to: '/finance/collections',
    search: { status: 'RECORDED' },
  },
  ADJUSTMENTS: { area: 'money', icon: 'receipt', to: '/finance/adjustments' },
  FAILED_JOBS: { area: 'system', icon: 'alert', to: '/failed-jobs' },
};

/** A key this version does not know (an API deployed first) is left out. */
const known = (work: readonly StaffWork[]) => work.filter((w) => w.key in WORK);

export interface WorkGroup {
  area: WorkArea;
  items: StaffWork[];
}

/** What waits, by area; and the rest, for one quiet line. Late work comes first in its area. */
export function sortWork(work: readonly StaffWork[]): { waiting: WorkGroup[]; clear: WorkKey[] } {
  const all = known(work);
  const urgentFirst = (a: StaffWork, b: StaffWork) => Number(!!b.urgent) - Number(!!a.urgent);
  return {
    waiting: WORK_AREAS.map((area) => ({
      area,
      items: all.filter((w) => w.count > 0 && WORK[w.key].area === area).sort(urgentFirst),
    })).filter((group) => group.items.length > 0),
    clear: all.filter((w) => w.count === 0).map((w) => w.key),
  };
}

/** How much waits behind a page of the menu: its own path and, for finance, the tabs below it. */
export function waitingAt(work: readonly StaffWork[], page: string): number {
  return known(work)
    .filter((w) => WORK[w.key].to === page || WORK[w.key].to.startsWith(`${page}/`))
    .reduce((sum, w) => sum + w.count, 0);
}
