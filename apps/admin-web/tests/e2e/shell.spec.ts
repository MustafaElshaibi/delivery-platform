import { expect, test } from '@playwright/test';
import { menuLink, openPage } from './helpers';
import { operationsSignIn, staffAccount } from './staff';

/** The frame around every page (T-DESIGN-005): the sidebar, the small-screen menu, the overview. */
test('the menu shows what the role may open, and works on a small screen', async ({ page }) => {
  test.setTimeout(90_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));

  const attention = page.getByTestId('attention');
  // Waiting work, or the line that says there is none, once the numbers are there.
  await expect(
    attention.locator('.work-link').first().or(attention.getByTestId('all-clear')),
  ).toBeVisible();
  await expect(page.getByTestId('order-figures')).toBeVisible();

  await expect(menuLink(page, 'Orders')).toBeVisible();
  await expect(page.locator('a[href="/staff"]')).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(menuLink(page, 'Orders')).toBeHidden();
  const open = page.getByRole('button', { name: 'Menu', exact: true });
  await open.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(open).toBeFocused();

  await open.click();
  await menuLink(page, 'Deliveries', page.getByRole('dialog')).click();
  await expect(page).toHaveURL(/\/deliveries$/);
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByRole('heading', { level: 1, name: 'Deliveries' })).toBeVisible();

  // No page is wider than the screen: wide tables scroll inside their card.
  for (const path of ['/', '/orders', '/deliveries', '/merchants', '/couriers']) {
    await page.goto(path);
    await expect(page.getByRole('heading', { level: 1 })).toBeVisible();
    await page.waitForLoadState('networkidle');
    const extra = await page.evaluate(
      () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
    );
    expect(extra, `${path} is wider than the screen`).toBeLessThanOrEqual(0);
  }
});

/** T-WEB-018: the finder, the folded groups, the title of a tab and filters that survive Back. */
test('staff reach a page by name and find it as they left it', async ({ page }) => {
  test.setTimeout(90_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));

  const goTo = page.getByRole('button', { name: 'Go to…' });
  await expect(goTo).toBeEnabled();
  await page.keyboard.press('Control+k');
  const finder = page.getByTestId('finder');
  await finder.getByRole('combobox').fill('courier p');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/courier-pay$/);
  await expect(page).toHaveTitle(/^Courier pay · /);
  await expect(finder).toHaveCount(0);
  // The folded group that holds the page is open; the other one is not.
  await expect(menuLink(page, 'Policies')).toBeVisible();
  await expect(menuLink(page, 'Users')).toBeHidden();
  await openPage(page, 'Users');
  await expect(page).toHaveURL(/\/users$/);
  await expect(menuLink(page, 'Policies')).toBeHidden();

  await goTo.click();
  await finder.getByRole('combobox').fill('no such page');
  await finder.getByRole('option', { name: /merchants/ }).click();
  await expect(page).toHaveURL(/\/merchants$/);
  await expect(page.getByLabel('Name contains')).toHaveValue('no such page');

  // A search on a page is there again after Back, and gone on a new visit.
  await openPage(page, 'Customers');
  await expect(page.getByRole('button', { name: 'Search', exact: true })).toBeEnabled();
  await page.getByLabel('Name, email or last digits of the phone').fill('nobody at all');
  await page.getByRole('button', { name: 'Search', exact: true }).click();
  await expect(page.getByText('Nobody matches.')).toBeVisible();
  await openPage(page, 'Reviews');
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await page.goBack();
  await expect(page.getByLabel('Name, email or last digits of the phone')).toHaveValue(
    'nobody at all',
  );
  await expect(page).toHaveURL(/\/customers$/);
  await openPage(page, 'Reviews');
  // The address changes first; the search goes when the page does.
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await openPage(page, 'Customers');
  await expect(page.getByLabel('Name, email or last digits of the phone')).toHaveValue('');
});

test('a failed connection says so and offers another try', async ({ page }) => {
  test.setTimeout(90_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await openPage(page, 'Orders');
  const status = page.getByTestId('orders-status');
  await expect(page.getByTestId('orders').or(page.getByTestId('no-orders'))).toBeVisible();

  // While the page is open: a line above it, and never "no orders".
  await page.route('**/_serverFn/**', (route) => route.abort());
  await status.selectOption('EXPIRED');
  const failed = page.getByTestId('connection-failed');
  await expect(failed).toBeVisible();
  await expect(page.getByTestId('no-orders')).toHaveCount(0);

  // On the way to another page: the page says it, with the same way out.
  await openPage(page, 'Reviews');
  const again = page.getByTestId('page-failed').getByRole('button', { name: 'Try again' });
  await expect(again).toBeVisible();
  await page.unroute('**/_serverFn/**');
  await again.click();
  await expect(page.getByRole('heading', { level: 1, name: 'Reviews' })).toBeVisible();
  await expect(failed).toHaveCount(0);
});

/** T-WEB-023: tables as cards on a phone, and what an action without an answer says. */
test('a phone shows a wide table as cards, and a lost answer as a toast', async ({ page }) => {
  test.setTimeout(90_000);
  await operationsSignIn(page, await staffAccount('SUPER_ADMIN'), 'SUPER_ADMIN');
  await page.goto('/geo');
  const table = page.locator('table.ws-table').first();
  await expect(table).toBeVisible();
  await expect(table).not.toHaveAttribute('data-cards');
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(table).toHaveAttribute('data-cards');
  // Every value says its column, and nothing is cut off at the side.
  await expect(table.locator('tbody td').first()).toHaveAttribute('data-label', 'Code');
  const cut = await table.evaluate((t) => t.scrollWidth - t.parentElement!.clientWidth);
  expect(cut).toBeLessThanOrEqual(0);
  await page.setViewportSize({ width: 1280, height: 860 });
  await expect(table).not.toHaveAttribute('data-cards');

  await page.goto('/account');
  // A form that waits for its answer itself, not a mutation the router hears of.
  const change = page.getByRole('button', { name: 'Change password' });
  await expect(change).toBeEnabled();
  await page.getByLabel('Current password').fill('not the password');
  await page.getByLabel('New password', { exact: true }).fill('another passphrase');
  await page.getByLabel(/^Repeat/).fill('another passphrase');
  await page.route('**/_serverFn/**', (route) => route.abort());
  await change.click();
  const toast = page.getByTestId('toasts').locator('[data-tone=bad]');
  await expect(toast).toContainText('No answer came from the server');
  // It leaves when it is closed, not while it is being read.
  await toast.getByRole('button', { name: 'Close' }).click();
  await expect(toast).toHaveCount(0);
  await page.unroute('**/_serverFn/**');
});
