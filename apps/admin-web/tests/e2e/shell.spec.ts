import { expect, test } from '@playwright/test';
import { operationsSignIn, staffAccount } from './staff';

/** The frame around every page (T-DESIGN-005): the sidebar, the small-screen menu, the overview. */
test('the menu shows what the role may open, and works on a small screen', async ({ page }) => {
  test.setTimeout(90_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));

  const attention = page.getByTestId('attention');
  await expect(attention.locator('dd').filter({ hasText: /^\d+$/ })).toHaveCount(3);

  await expect(page.getByRole('link', { name: 'Orders', exact: true })).toBeVisible();
  await expect(page.getByRole('link', { name: 'Staff', exact: true })).toHaveCount(0);

  await page.setViewportSize({ width: 390, height: 844 });
  await expect(page.getByRole('link', { name: 'Orders', exact: true })).toBeHidden();
  const open = page.getByRole('button', { name: 'Menu', exact: true });
  await open.click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(open).toBeFocused();

  await open.click();
  await page.getByRole('dialog').getByRole('link', { name: 'Deliveries', exact: true }).click();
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
