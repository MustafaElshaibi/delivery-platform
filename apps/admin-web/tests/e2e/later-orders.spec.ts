import { randomInt } from 'node:crypto';
import { expect, type Page, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import {
  api,
  merchantAction,
  orderRefOf,
  placeLaterOrder,
  passStartTime,
  seedDeliveryBranch,
  setSeedToken,
  withDb,
} from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';
import { nextCode } from './finance-seed';
import { signIn } from './helpers';
import { seedingAdmin } from './refunds-seed';

/**
 * Orders for a later time in the console (T-ORDER-011): the permission per kind of store, the
 * market's policy, the branch's settings read only, the order list and detail, and the list of
 * later orders that need attention.
 */

/** A staff account with one role, signed in to the browser with a new second factor. */
async function signInStaff(page: Page, role: 'SUPER_ADMIN' | 'FINANCE'): Promise<void> {
  const email = `later-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Later orders', 'ACTIVE', now(), now()
         FROM users WHERE email = $2
       RETURNING id`,
      [email, ADMIN_EMAIL],
    );
    await db.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [
      created.rows[0]!.id,
      role,
    ]);
  });
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const { secret } = await api<{ secret: string }>(
    'POST',
    '/me/mfa/totp/enroll',
    {},
    login.accessToken,
  );
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 45_000 });
  await signIn(page, email, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/, { timeout: 30_000 });
  await page.getByLabel('6-digit code').fill(await nextCode(email, totp));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', role);
}

test('later orders are allowed, watched and read in the console', async ({ page, browser }) => {
  test.setTimeout(240_000);
  setSeedToken(await seedingAdmin());
  const branch = await seedDeliveryBranch();
  await api(
    'PATCH',
    `/merchant/stores/${branch.storeId}`,
    { phone: '+967770123456' },
    branch.ownerToken,
  );
  const marketCode = await withDb(async (db) => {
    const r = await db.query<{ code: string }>('SELECT code FROM markets WHERE id = $1', [
      branch.marketId,
    ]);
    return r.rows[0]!.code;
  });
  await signInStaff(page, 'SUPER_ADMIN');

  const storeCard = page.getByTestId('store-later-orders');
  const openStoreSettings = async () => {
    await page.goto(`/merchants/${branch.merchantId}`);
    const open = page
      .getByTestId(`branch-${branch.storeName}`)
      .getByRole('button', { name: 'Later orders' });
    await expect(async () => {
      if (!(await storeCard.isVisible())) await open.click();
      await expect(storeCard).toContainText('Shortest notice', { timeout: 2000 });
    }).toPass();
  };

  await test.step('off: the branch detail says why, read only', async () => {
    await openStoreSettings();
    await expect(storeCard).toContainText('switched off in the market');
    await expect(storeCard.getByRole('checkbox')).toHaveCount(0);
    await expect(storeCard.getByRole('textbox')).toHaveCount(0);
  });

  await test.step('the kind of store is allowed in the market', async () => {
    await page.goto('/store-types');
    const type = page.getByTestId('store-type-RESTAURANT');
    await expect(type.getByRole('button', { name: /^Markets/ })).toBeEnabled();
    await type.getByRole('button', { name: /^Markets/ }).click();
    const box = type.getByTestId(`type-later-${marketCode}`).getByRole('checkbox');
    await expect(box).not.toBeChecked();
    await box.click();
    await expect(box).toBeChecked();
    await openStoreSettings();
    await expect(storeCard).toContainText('switched off in the market');
  });

  await test.step('the market’s policy is switched on, with its labels', async () => {
    const url = `/policies?scope=MARKET&subjectId=${branch.marketId}`;
    await page.goto(url);
    const policy = page.getByTestId('policy-order.scheduled');
    await expect(policy).toContainText('Orders for a later time');
    await policy.getByRole('button', { name: /Override here|Change/ }).click();
    await policy.getByLabel('Offer orders for later').check();
    await policy.getByLabel('Reason for the change').fill('E2E orders for later');
    await policy.getByRole('button', { name: 'Save' }).click();
    await expect(policy.getByTestId('policy-source')).toContainText('Set');
    await openStoreSettings();
    await expect(storeCard).toContainText('the store has not switched it on');
    await api(
      'PUT',
      `/merchant/stores/${branch.storeId}/later-orders`,
      { enabled: true },
      branch.ownerToken,
    );
    await openStoreSettings();
    await expect(storeCard).toContainText('Customers can choose a later time.');
  });

  const order = await placeLaterOrder(branch);
  const ref = await orderRefOf(order);
  await merchantAction(branch, order, 'accept', 'PLACED');
  await passStartTime(order);

  await test.step('it needs attention, in words, with the store’s phone', async () => {
    await page.goto('/orders');
    const row = page.getByTestId(`later-order-${order}`);
    await expect(row).toContainText(ref);
    await expect(row).toContainText('Cooking has not started');
    await expect(row).toContainText(/\d\d:\d\d–\d\d:\d\d/);
    await expect(row.getByRole('link', { name: '+967770123456' })).toHaveAttribute(
      'href',
      'tel:+967770123456',
    );
  });

  await test.step('the list filters later orders and shows their window', async () => {
    await page.getByLabel('Later orders only').check();
    const listed = page.getByTestId('orders').getByTestId(`order-${order}`);
    await expect(listed.getByTestId('delivery-window')).toContainText('For later');
    const rows = page.getByTestId('orders').locator('tbody tr');
    await expect(page.getByTestId('orders').getByTestId('delivery-window')).toHaveCount(
      await rows.count(),
    );
  });

  await test.step('a search finds the order and stays out of every URL (ASVS 14.2.1)', async () => {
    const urls: string[] = [];
    page.on('request', (request) => urls.push(request.url()));
    await page.getByLabel('Order number or customer phone').fill(ref);
    await page.getByRole('button', { name: 'Find', exact: true }).click();
    const listed = page.getByTestId('orders').locator('tbody tr');
    await expect(listed).toHaveCount(1);
    await expect(listed).toContainText(ref);
    expect(urls.length).toBeGreaterThan(0);
    expect(urls.filter((url) => decodeURIComponent(url).includes(ref))).toEqual([]);
  });

  await test.step('the order shows its window and until when it can be cancelled', async () => {
    await page.goto(`/orders/${order}`);
    const window = page.getByTestId('later-window');
    await expect(window).toContainText('Delivery window');
    await expect(window).toContainText('Customer can cancel until');
  });

  await test.step('finance reads the list without the store’s phone', async () => {
    const context = await browser.newContext();
    const other = await context.newPage();
    await signInStaff(other, 'FINANCE');
    await other.goto('/orders');
    const row = other.getByTestId(`later-order-${order}`);
    await expect(row).toContainText('Cooking has not started');
    await expect(row.getByRole('link', { name: '+967770123456' })).toHaveCount(0);
    await context.close();
  });
});
