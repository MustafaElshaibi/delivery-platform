import { expect, test } from '@playwright/test';
import {
  type OrderingBranch,
  placeOrder,
  seedOrderingBranch,
  sectionLink,
  signIn,
} from './helpers';

/** The sidebar, the first page with its figures, and the toasts (T-MERCHANT-012, T-WEB-023). */
const PASSWORD = 'maple e2e passphrase 1';
let branch: OrderingBranch;

test.beforeAll(async () => {
  branch = await seedOrderingBranch(PASSWORD);
  await placeOrder(branch);
});

test('the sidebar holds the branch, its merchant and the waiting orders', async ({ page }) => {
  await signIn(page, branch.ownerEmail, PASSWORD);
  const home = page.getByTestId('today-waiting');
  await expect(home).toContainText('1');
  await expect(page.getByTestId('today-delivered')).toContainText('0');
  // The branch is there before it is opened, with its count beside the link.
  const orders = sectionLink(page, 'Orders');
  await expect(orders.locator('..')).toContainText('1 waiting');
  for (const name of ['Sales', 'Reviews', 'Menu & products'])
    await expect(sectionLink(page, name)).toBeVisible();
  // Once each: what the sidebar has, the page does not repeat.
  await expect(page.getByRole('link', { name: 'Team' })).toHaveCount(1);

  await sectionLink(page, 'Sales').click();
  await expect(page).toHaveURL(new RegExp(`/stores/${branch.storeId}/sales$`));
  await expect(sectionLink(page, 'Sales')).toHaveAttribute('aria-current', 'page');
  await page.getByRole('link', { name: 'Team' }).click();
  // On a page of the merchant the branch stays.
  await expect(page).toHaveURL(/\/team\//);
  await expect(sectionLink(page, 'Orders')).toBeVisible();

  // A phone has the tabs of the branch and the bar at the bottom instead.
  await page.setViewportSize({ width: 390, height: 844 });
  await expect(sectionLink(page, 'Orders')).toBeHidden();
  await page.getByRole('link', { name: 'My branches', exact: true }).click();
  await page.getByRole('link', { name: branch.storeName }).click();
  await expect(sectionLink(page, 'Orders')).toBeVisible();
  const extra = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(extra).toBeLessThanOrEqual(0);
});

test('an action without an answer is told in a toast, also above a dialog', async ({ page }) => {
  await signIn(page, branch.ownerEmail, PASSWORD);
  await page.getByRole('link', { name: 'Team' }).click();
  await page.getByLabel('Member email').fill('someone@example.test');
  await page.route('**/_serverFn/**', (route) => route.abort());
  await page.getByRole('button', { name: 'Create invitation' }).click();
  const toast = page.getByTestId('toasts').locator('[data-tone=bad]');
  await expect(toast).toContainText('No answer came from the server');
  await toast.getByRole('button', { name: 'Close' }).click();
  await expect(toast).toHaveCount(0);
  await page.unroute('**/_serverFn/**');
});

test('a wrong address says so in plain words', async ({ page }) => {
  await signIn(page, branch.ownerEmail, PASSWORD);
  await page.goto('/settlements/not-an-id');
  await expect(page.getByRole('alert').first()).toBeVisible();
  await expect(page.locator('main')).not.toContainText('invalid_format');
});
