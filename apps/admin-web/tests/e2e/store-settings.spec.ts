import { expect, test } from '@playwright/test';
import { randomInt } from 'node:crypto';
import { type DeliveryBranch, placeOrder, seedDeliveryBranch, withDb } from './delivery-seed';
import { seedingAdmin } from './refunds-seed';
import { operationsSignIn, staffAccount } from './staff';

/** Functions that had no screen (T-WEB-021): branch settings, a member leaving, file storage. */
let branch: DeliveryBranch;
test.beforeAll(async () => {
  test.setTimeout(120_000);
  await seedingAdmin();
  branch = await seedDeliveryBranch();
  // A second person in the team, as an accepted invitation leaves them.
  await withDb(async (db) => {
    const user = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       VALUES (gen_random_uuid(), $1, '-', 'Nadia Helper', 'ACTIVE', now(), now()) RETURNING id`,
      [`helper-${randomInt(0, 1e9)}@example.test`],
    );
    await db.query(
      `INSERT INTO merchant_members (id, merchant_id, user_id, role, all_branches, updated_at)
       VALUES (gen_random_uuid(), $1, $2, 'STAFF', true, now())`,
      [branch.merchantId, user.rows[0]!.id],
    );
  });
});

test('Operations set how a branch delivers and counts stock, and remove a member', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.goto(`/merchants/${branch.merchantId}`);
  const row = page.getByTestId(`branch-${branch.storeName}`);
  await row.getByRole('button', { name: 'Settings' }).click();
  const card = page.getByTestId('store-settings');

  await test.step('the delivery mode is saved and shown in the list', async () => {
    await expect(card.getByLabel('Platform couriers only')).toBeChecked();
    await expect(card.getByRole('button', { name: 'Save delivery' })).toBeDisabled();
    await card.getByLabel('Store first, then platform').check();
    await card.getByRole('button', { name: 'Save delivery' }).click();
    await expect(card.getByText('Saved.')).toBeVisible();
    await expect(row).toContainText('Store first, then platform');
    await card.getByLabel('Platform couriers only').check();
    await card.getByRole('button', { name: 'Save delivery' }).click();
    await expect(row).toContainText('Platform couriers only');
  });

  await test.step('stock is counted, and stays so while an open order holds some', async () => {
    await card.getByLabel('Counted').check();
    await card.getByRole('button', { name: 'Save stock' }).click();
    // The other setting may still say that it was saved.
    const stock = card.getByRole('group', { name: 'Stock' }).locator('..');
    await expect(stock.getByText('Saved.')).toBeVisible();
    await withDb((db) =>
      db.query('UPDATE inventory_items SET on_hand = 5 WHERE store_id = $1', [branch.storeId]),
    );
    await placeOrder(branch);
    await card.getByLabel('Available or sold out').check();
    await card.getByRole('button', { name: 'Save stock' }).click();
    await expect(card.getByRole('alert')).toContainText('Stock is reserved for open orders');
  });

  await test.step('a member leaves after a question; the last owner cannot', async () => {
    const members = page.getByTestId('members').getByRole('listitem');
    const helper = members.filter({ hasText: 'Nadia Helper' });
    await helper.getByRole('button', { name: 'Remove Nadia Helper' }).click();
    const question = page.getByRole('dialog', { name: 'Remove this member?' });
    await question.getByRole('button', { name: 'Cancel' }).click();
    await expect(helper).toHaveCount(1);
    await helper.getByRole('button', { name: 'Remove Nadia Helper' }).click();
    await question.getByRole('button', { name: 'Remove member' }).click();
    await expect(page.getByText('Nadia Helper was removed.')).toBeVisible();
    await expect(helper).toHaveCount(0);

    await members
      .filter({ hasText: 'Owner' })
      .getByRole('button', { name: /^Remove/ })
      .click();
    await question.getByRole('button', { name: 'Remove member' }).click();
    await expect(members.getByRole('alert')).toContainText('must keep at least one owner');
    await expect(members).toHaveCount(1);
  });
});

test('Operations see whether files can be kept', async ({ page }) => {
  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.goto('/storage');
  await expect(page.getByRole('heading', { level: 1, name: 'File storage' })).toBeVisible();
  // Continuous integration may run without a storage service; the page tells which it is.
  const status = page.getByTestId('storage-status');
  await expect(status).toHaveAttribute('data-state', /^(ok|unreachable|notConfigured)$/);
  await page.getByRole('button', { name: 'Check again' }).click();
  await expect(status).toBeVisible();
  await page.getByTestId('language-switch').click();
  await expect(page.getByRole('heading', { level: 1 })).toHaveText('تخزين الملفات');
});
