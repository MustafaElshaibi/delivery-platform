import { expect, test } from '@playwright/test';
import { adminToken, api } from './admin-session';
import {
  type OrderingBranch,
  seedOrderingBranch,
  seedStoreDebt,
  signIn,
  verifiedPerson,
} from './helpers';

/**
 * The merchant's own couriers (T-DELIVERY-011) through the real stack: the owner nominates a
 * phone number, the person accepts from their own account (through the API), Operations approves
 * (through the admin API here; the admin-web journey drives that screen), and the owner sees the
 * courier and later ends the employment.
 */
test.describe.configure({ mode: 'serial' });

const OWNER_PASSWORD = 'willow e2e passphrase 1';
let branch: OrderingBranch;

test.beforeAll(async () => {
  branch = await seedOrderingBranch(OWNER_PASSWORD);
});

test('an owner nominates a courier, sees them once approved and ends the employment', async ({
  page,
}) => {
  const person = await verifiedPerson('Nominated Nabil');

  await test.step('the owner opens the couriers page', async () => {
    await signIn(page, branch.ownerEmail, OWNER_PASSWORD);
    await page.getByRole('link', { name: 'Couriers' }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Couriers');
    await expect(page.getByText('No couriers yet.')).toBeVisible();
  });

  const nominate = async () => {
    await page.getByLabel('Phone number of the courier').fill(person.phone);
    await page.getByRole('button', { name: 'Nominate' }).click();
  };

  await test.step('nominates by phone, without learning whether an account exists', async () => {
    await nominate();
    await expect(page.getByRole('status')).toContainText('Operations must approve');
    const nominations = page.getByTestId('nominations');
    await expect(nominations).toContainText('Waiting for the person to accept');
    await expect(nominations).not.toContainText(person.phone);
    await expect(nominations).not.toContainText('Nominated Nabil');
    expect(page.url()).not.toContain(person.phone.slice(1));
  });

  await test.step('a second nomination of the number is refused', async () => {
    await nominate();
    await expect(page.getByRole('alert')).toContainText('already waiting');
  });

  await test.step('the person accepts and Operations approves', async () => {
    const mine = await api<{ id: string }[]>(
      'GET',
      '/courier/nominations',
      undefined,
      person.token,
    );
    await api('POST', `/courier/nominations/${mine[0]!.id}/accept`, {}, person.token);
    await api(
      'POST',
      `/admin/couriers/${person.userId}/approve`,
      { reason: 'Documents verified (e2e)' },
      await adminToken(),
    );
  });

  const row = page.getByTestId(`courier-${person.userId}`);

  await test.step('the merchant sees the courier', async () => {
    await page.reload();
    await expect(row).toContainText('Nominated Nabil');
    await expect(row).toContainText('Approved');
    await expect(row).toContainText('All branches');
    await expect(page.getByTestId('nominations')).toContainText('Accepted');
  });

  await test.step('ending the employment needs a reason and removes access', async () => {
    await row.getByRole('button', { name: 'End employment', exact: true }).click();
    await expect(row).toContainText('loses access');
    const confirm = row.getByRole('button', { name: 'End employment and remove access' });
    await expect(confirm).toBeDisabled();
    await row.getByLabel('Reason (recorded)').fill('Season over (e2e)');
    await confirm.click();
    await expect(row.getByTestId('courier-state')).toHaveAttribute('data-status', 'ENDED');
  });
});

test('a store at its debt limit is told so (D-074)', async ({ page }) => {
  const token = await adminToken();
  await api(
    'PATCH',
    `/admin/stores/${branch.storeId}/admin-settings`,
    { deliveryMode: 'STORE_ONLY' },
    token,
  );
  await seedStoreDebt(branch, 50_000);
  await api(
    'PUT',
    `/admin/policies/merchant.debt_limit/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: { limit: { amountMinor: '40000', currency: 'YER' } },
      reason: 'End-to-end journey',
      expectedRevision: 0,
    },
    token,
  );
  await signIn(page, branch.ownerEmail, OWNER_PASSWORD);
  await expect(page.getByTestId('debt-notice')).toContainText('Pay Wassel to receive orders');
  await page.getByRole('link', { name: 'Statements' }).click();
  await expect(page.getByTestId('debt-amounts')).toContainText('You owe the platform');
  await expect(page.getByTestId('debt-amounts')).toContainText('500.00');
});
