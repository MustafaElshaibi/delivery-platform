import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import {
  api,
  asDatabaseOwner,
  merchantAction,
  placeOrder,
  seedDeliveryBranch,
  setSeedToken,
} from './delivery-seed';
import { ADMIN_PASSWORD } from './env';
import { openPage } from './helpers';
import { operationsSignIn, staffAccount } from './staff';

/** How a market does, for staff (T-WEB-020). What the figures count is tested against the API. */

/** A super administrator's API session for seeding: enrols MFA on this file's own account. */
async function seedingToken(): Promise<string> {
  const email = await staffAccount('SUPER_ADMIN');
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const { secret } = await api<{ secret: string }>(
    'POST',
    '/me/mfa/totp/enroll',
    undefined,
    login.accessToken,
  );
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
  return login.accessToken;
}

test('Operations sees how a market does, and takes it as a file', async ({ page, context }) => {
  test.setTimeout(150_000);
  setSeedToken(await seedingToken());
  const branch = await seedDeliveryBranch();
  // A second market: with only one, there is nothing to choose.
  await seedDeliveryBranch();
  const end = (orderId: string, status: string, reason: string) =>
    asDatabaseOwner(
      `UPDATE orders SET status = $2::"OrderStatus", closed_reason = $3, closed_at = now()
        WHERE id = $1`,
      [orderId, status, reason],
    );
  await end(await placeOrder(branch), 'COMPLETED', 'DELIVERED');
  await end(await placeOrder(branch), 'REJECTED', 'TOO_BUSY');
  await merchantAction(branch, await placeOrder(branch), 'accept', 'PLACED');

  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await openPage(page, 'Insights');
  // The Overview has a list of markets too.
  await expect(page.getByRole('heading', { name: 'Insights' })).toBeVisible();
  await page.getByLabel('Market', { exact: true }).selectOption(branch.marketId);
  const figure = (id: string) => page.getByTestId(`figure-${id}`);

  await test.step('sales, stores and why orders were lost', async () => {
    await expect(figure('delivered').locator('dd').first()).toHaveText('1');
    await expect(figure('sales')).toContainText('YER');
    await expect(figure('lost').locator('dd').first()).toHaveText('1');
    await expect(page.getByTestId('insights-best-stores')).toContainText(branch.storeName);
    await expect(page.getByTestId('insights-lost-stores')).toContainText('1 / 3 (33%)');
    await expect(page.getByTestId('insights-outcomes')).toContainText('The store was too busy');
    const perDay = page.getByTestId('sales-per-day');
    await perDay.getByRole('img').focus();
    await page.keyboard.press('End');
    await expect(perDay.getByRole('img')).toHaveAttribute('aria-label', /1 delivered order/);
  });

  await test.step('another period, then dates', async () => {
    const choices = page.getByTestId('insights-choices');
    await choices.getByRole('button', { name: 'Today' }).click();
    await expect(page).toHaveURL(/days=1(&|$)/);
    await expect(page.getByTestId('sales-per-day')).toHaveCount(0);
    await choices.getByRole('button', { name: 'Dates' }).click();
    // Six months before: longer than the page allows, and it says so.
    const day = await choices.getByLabel('Last day').inputValue();
    const early = new Date(Date.parse(day) - 180 * 86_400_000).toISOString().slice(0, 10);
    await choices.getByLabel('First day').fill(early);
    await expect(page.getByRole('alert')).toHaveText('Choose at most 92 days.');
    await choices.getByRole('button', { name: '7 days' }).click();
    await expect(figure('delivered').locator('dd').first()).toHaveText('1');
  });

  await test.step('the report shows the same, and downloads', async () => {
    await page.getByTestId('open-report-insights-sales').click();
    const report = page.getByRole('dialog');
    await expect(report).toContainText('The store was too busy');
    const download = page.waitForEvent('download');
    await report.getByTestId('report-xlsx').click();
    expect((await download).suggestedFilename()).toMatch(/insights-sales.*\.xlsx$/);
    await report.getByTestId('report-close').click();
  });

  await test.step('deliveries, in Arabic on a phone, without a sideways scroll', async () => {
    await page.getByRole('button', { name: 'Delivery and couriers' }).click();
    await expect(figure('deliveries').locator('dd').first()).toHaveText('1');
    await expect(page.getByTestId('insights-couriers')).toBeVisible();
    await context.addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.setViewportSize({ width: 390, height: 844 });
    // The address keeps the market and the view.
    await page.reload();
    await expect(page.getByRole('heading', { name: 'المؤشرات' })).toBeVisible();
    await expect(page.getByTestId('time-doorToDoor')).toContainText('من الطلب إلى التسليم');
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
      ),
    ).toBe(0);
  });
});
