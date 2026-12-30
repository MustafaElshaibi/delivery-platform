import { expect, test } from '@playwright/test';
import { seedDeliveryBranch, setSeedToken } from './delivery-seed';
import { createFinanceStaff, financeSignIn } from './finance-seed';
import { seedingAdmin } from './refunds-seed';

/**
 * Online payment at branches that deliver with their own couriers (D-056): off until Finance turns
 * it on for a market, with its texts in Arabic and English.
 */
test('Finance allows online payment with store couriers for one market', async ({ page }) => {
  test.setTimeout(150_000);
  setSeedToken(await seedingAdmin());
  const branch = await seedDeliveryBranch();
  await financeSignIn(page, await createFinanceStaff('online'));
  const url = `/policies?scope=MARKET&subjectId=${branch.marketId}`;
  await page.goto(url);
  const policy = page.getByTestId('policy-payments.online_store_courier');
  await expect(policy).toContainText('Online payment with store couriers');
  await expect(policy).toContainText('commission only');

  await policy.getByRole('button', { name: /Override here|Change/ }).click();
  const box = policy.getByLabel('Allow online payment');
  await expect(box).not.toBeChecked();
  await box.check();
  await policy.getByLabel('Reason for the change').fill('E2E store couriers online');
  await policy.getByRole('button', { name: 'Save' }).click();
  await expect(policy.getByTestId('policy-source')).toContainText('Set');

  await page.context().addCookies([{ name: 'dp_lang', value: 'ar', url: page.url() }]);
  for (const [name, width, height] of [
    ['desktop', 1280, 800],
    ['phone', 390, 844],
  ] as const) {
    await page.setViewportSize({ width, height });
    await page.goto(url);
    await expect(policy).toContainText('الدفع الإلكتروني مع مندوبي المتاجر');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    expect(
      await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth),
    ).toBeLessThanOrEqual(0);
    await policy.screenshot({ path: `test-results/store-courier-ar-${name}.png` });
    await page.context().addCookies([{ name: 'dp_lang', value: 'en', url: page.url() }]);
    await page.goto(url);
    await expect(policy).toContainText('Online payment with store couriers');
    await policy.screenshot({ path: `test-results/store-courier-en-${name}.png` });
    await page.context().addCookies([{ name: 'dp_lang', value: 'ar', url: page.url() }]);
  }
});
