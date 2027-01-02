import {
  createMemoryHistory,
  createRootRoute,
  createRouter,
  RouterProvider,
} from '@tanstack/react-router';
import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrderWeek } from '../../src/components/order-week';
import { SideNav } from '../../src/components/side-nav';
import { WorkList } from '../../src/components/work-list';
import { I18nProvider } from '../../src/i18n/i18n';
import type { Locale } from '../../src/i18n/locale';
import { ar } from '../../src/i18n/messages.ar';
import { en } from '../../src/i18n/messages.en';
import { FINANCE_TABS, groupsFor, MENU, pageName } from '../../src/lib/menu';
import { findPages, orderNumberIn, plain } from '../../src/lib/page-finder';
import { sortWork, type StaffWork, WORK, waitingAt } from '../../src/lib/staff-work';

const work: StaffWork[] = [
  { key: 'DELIVERIES_NO_COURIER', count: 3 },
  { key: 'ORDERS_UNANSWERED', count: 2, urgent: 1 },
  { key: 'ORDERS_LATE', count: 4 },
  { key: 'REFUND_REQUESTS', count: 4 },
  { key: 'CASH_REFUNDS', count: 1 },
  { key: 'STATEMENTS', count: 0 },
  { key: 'FAILED_JOBS', count: 5 },
];
const allPermissions = {
  permissions: [...MENU, ...FINANCE_TABS].flatMap((g) =>
    g.pages.flatMap((p) => [...(p.all ?? []), ...(p.any ?? [])]),
  ),
};
const everyPage = [...MENU, ...FINANCE_TABS].flatMap((g) => g.pages);

/** A component inside a router at `path`, as static HTML. */
async function render(node: ReactNode, path = '/', locale: Locale = 'en') {
  const router = createRouter({
    routeTree: createRootRoute({
      component: () => createElement(I18nProvider, { locale, children: node }),
      notFoundComponent: () => null,
    }),
    history: createMemoryHistory({ initialEntries: [path] }),
  });
  await router.load();
  return renderToStaticMarkup(createElement(RouterProvider, { router } as never));
}

describe('waiting work (T-WEB-018)', () => {
  it('groups what waits by area, late work first, and names what is clear', () => {
    const { waiting, clear } = sortWork(work);
    expect(waiting.map((g) => [g.area, g.items.map((i) => i.key)])).toEqual([
      ['orders', ['ORDERS_UNANSWERED', 'DELIVERIES_NO_COURIER', 'ORDERS_LATE']],
      ['money', ['REFUND_REQUESTS', 'CASH_REFUNDS']],
      ['system', ['FAILED_JOBS']],
    ]);
    expect(clear).toEqual(['STATEMENTS']);
  });

  it('leaves out a kind this version does not know', () => {
    const later = [{ key: 'SOMETHING_NEW', count: 9 } as unknown as StaffWork];
    expect(sortWork(later)).toEqual({ waiting: [], clear: [] });
    expect(waitingAt(later, '/finance')).toBe(0);
  });

  it('counts a page with the pages below it, and only those', () => {
    expect(waitingAt(work, '/finance')).toBe(5);
    expect(waitingAt(work, '/finance/refunds')).toBe(5);
    expect(waitingAt(work, '/orders')).toBe(6);
    expect(waitingAt(work, '/')).toBe(0);
    expect(waitingAt([{ key: 'COURIER_APPLICATIONS', count: 1 }], '/courier')).toBe(0);
  });

  it('every kind has a label in both languages and a page that is in the menu', () => {
    for (const [key, place] of Object.entries(WORK)) {
      expect(en.overview.work[key], key).toBeTruthy();
      expect(ar.overview.work[key], key).toBeTruthy();
      expect(
        everyPage.map((p) => p.to),
        key,
      ).toContain(place.to);
    }
  });

  it('shows a box per kind with its count, and says so when nothing waits', async () => {
    const html = await render(createElement(WorkList, { work }));
    expect(html).toContain('data-testid="work-ORDERS_UNANSWERED"');
    expect(html).toContain('1 urgent');
    expect(html).toContain('href="/finance/refunds"');
    expect(html).not.toContain('data-testid="work-STATEMENTS"');
    expect(html).toContain('Statements to approve');
    expect(await render(createElement(WorkList, { work: [] }))).toContain('all-clear');
  });

  it('a box never carries the exact name of a page, so each link of the console is distinct', () => {
    for (const t of [en, ar]) {
      const names = new Set(everyPage.map((p) => p.label(t)));
      for (const label of Object.values(t.overview.work))
        expect(names.has(label), label).toBe(false);
    }
  });
});

describe('orders of the week', () => {
  const day = (date: string, placed: number, completed: number, unsuccessful: number) => ({
    date,
    placed,
    completed,
    unsuccessful,
  });
  const market = {
    marketId: 'm1',
    code: 'aden-yer',
    name: 'Aden',
    timezone: 'Asia/Aden',
    open: 6,
    couriersOnline: 2,
    days: [day('2026-12-24', 10, 8, 1), day('2026-12-25', 7, 3, 2)],
  };

  it('puts today first and shows what is still in progress', async () => {
    const html = await render(createElement(OrderWeek, { markets: [market] }));
    expect(html.indexOf('25 Dec')).toBeLessThan(html.indexOf('24 Dec'));
    const row = /25 Dec.*?<\/tr>/.exec(html)![0];
    expect([...row.matchAll(/<td class="ws-end[^"]*">(\d+)</g)].map((m) => m[1])).toEqual([
      '7',
      '3',
      '2',
      '2',
    ]);
    expect(html).not.toContain('<select');
  });

  it('opens on the market that has orders', async () => {
    const quiet = { ...market, marketId: 'm0', open: 0, days: [day('2026-12-25', 0, 0, 0)] };
    const html = await render(createElement(OrderWeek, { markets: [quiet, market] }));
    expect(html).toMatch(/<option value="m1" selected=""/);
    expect(html).not.toContain(en.overview.noOrders);
  });

  it('offers a choice only with several markets, and survives none', async () => {
    const two = [market, { ...market, marketId: 'm2', name: 'Mukalla' }];
    expect(await render(createElement(OrderWeek, { markets: two }))).toContain('<select');
    expect(await render(createElement(OrderWeek, { markets: [] }))).toContain(
      en.overview.noMarkets,
    );
    const quiet = { ...market, days: [day('2026-12-25', 0, 0, 0)] };
    expect(await render(createElement(OrderWeek, { markets: [quiet] }))).toContain(
      en.overview.noOrders,
    );
  });
});

describe('the menu', () => {
  it('folds what is set up once, and opens the group that holds the page', async () => {
    const nav = createElement(SideNav, { profile: allPermissions, work });
    expect(await render(nav, '/orders')).not.toMatch(/<details[^>]* open/);
    const html = await render(nav, '/staff');
    expect(html.match(/<details[^>]* open/g)).toHaveLength(1);
    expect(html).toMatch(/aria-current="page"[^>]*>Staff</);
  });

  it('puts the count beside the link, so the link keeps the name of its page', async () => {
    const html = await render(createElement(SideNav, { profile: allPermissions, work }));
    expect(html).toMatch(/href="\/orders"[^>]*><svg.*?<\/svg>Orders<\/a><span[^>]*><span[^>]*>6</);
    expect(html).toContain('6 waiting');
  });

  it('shows only what the role may open, and no empty group', async () => {
    const html = await render(
      createElement(SideNav, { profile: { permissions: ['orders.read'] } }),
    );
    expect(html).toContain('href="/orders"');
    expect(html).toContain('href="/users"');
    expect(html).not.toContain('href="/staff"');
    expect(html).not.toContain(en.nav.groups.money);
  });

  it('names a page and the records below it', () => {
    expect(pageName(en, '/')).toBe(en.nav.overview);
    expect(pageName(en, '/orders/1234')).toBe(en.nav.orders);
    expect(pageName(en, '/finance/payouts/1234')).toBe(en.finance.tabs.payouts);
    expect(pageName(ar, '/courier-pay')).toBe(ar.nav.courierPay);
    expect(pageName(en, '/nowhere')).toBeUndefined();
  });

  it('no group of finance is empty for a role that sees the tabs', () => {
    const groups = groupsFor(FINANCE_TABS, { permissions: ['payments.read'] });
    expect(groups.map((g) => g.title)).toEqual(['customers']);
  });
});

describe('the quick finder', () => {
  it('finds pages by the start or a part of the name, in both languages', () => {
    expect(findPages(en, allPermissions, 'cour')[0]!.name).toMatch(/^Courier/);
    expect(findPages(en, allPermissions, 'fee').map((p) => p.to)).toEqual(['/delivery-fees']);
    expect(findPages(ar, allPermissions, 'الطلبات').map((p) => p.to)).toContain('/orders');
    expect(findPages(en, { permissions: [] }, 'orders')).toEqual([]);
    expect(findPages(en, allPermissions, 'zzz')).toEqual([]);
    expect(findPages(en, allPermissions, 'finance overview').map((p) => p.to)).toEqual([
      '/finance/overview',
    ]);
  });

  it('lists each page once, and no two by the same name', () => {
    const all = findPages(en, allPermissions, '');
    expect(new Set(all.map((p) => p.to)).size).toBe(all.length);
    expect(new Set(all.map((p) => p.name)).size).toBe(all.length);
  });

  it('reads Arabic as people type it', () => {
    expect(plain('أجورُ المندوبة')).toBe(plain('اجور المندوبه'));
  });

  it('reads an order number, also with Arabic digits, and nothing else', () => {
    expect(orderNumberIn('#1042')).toBe('1042');
    expect(orderNumberIn('١٠٤٢')).toBe('1042');
    for (const text of ['', 'abc', '10a', '0770', '+967770123456']) {
      expect(orderNumberIn(text)).toBeNull();
    }
  });
});
