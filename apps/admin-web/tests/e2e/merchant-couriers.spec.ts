import { expect, type Page, test } from '@playwright/test';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import {
  api,
  courierApplicant,
  type DeliveryBranch,
  escalate,
  merchantAction,
  placeOrder,
  seedDeliveryBranch,
  setSeedToken,
  unusedPhone,
  withDb,
} from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';
import { signIn } from './helpers';

/**
 * Merchant couriers and delivery legs (T-DELIVERY-011) through the real stack: the owner
 * nominates and the person accepts through the API, Operations approves in the console, the
 * merchant sees the courier; then staff give a STORE_FIRST delivery to platform couriers.
 * The staff accounts are this file's own, so it runs alone or after the console journeys.
 */
test.describe.configure({ mode: 'serial' });

/** A staff account with one role, sharing the bootstrap administrator's test password. */
async function staffAccount(role: 'SUPER_ADMIN' | 'OPS_ADMIN'): Promise<string> {
  const email = `courier-staff-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Courier journey staff', 'ACTIVE', now(), now()
         FROM users WHERE email = $2
       RETURNING id`,
      [email, ADMIN_EMAIL],
    );
    await db.query('INSERT INTO user_roles (user_id, role) VALUES ($1, $2)', [
      created.rows[0]!.id,
      role,
    ]);
  });
  return email;
}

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

async function operationsSignIn(page: Page, email: string): Promise<void> {
  await signIn(page, email, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/setup$/);
  await page.getByRole('button', { name: 'Start setup' }).click();
  const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  await page.getByLabel('6-digit code from the app').fill(totp.generate());
  await page.getByRole('button', { name: 'Activate' }).click();
  await page.getByRole('link', { name: /continue/ }).click();
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'OPS_ADMIN');
}

test('Operations approves a nominated store courier and moves a delivery to the platform', async ({
  page,
}) => {
  test.setTimeout(150_000);
  const token = await seedingToken();
  setSeedToken(token);
  const branch: DeliveryBranch = await seedDeliveryBranch();
  const merchantId = await withDb(async (db) => {
    const r = await db.query<{ merchant_id: string }>(
      'SELECT merchant_id FROM stores WHERE id = $1',
      [branch.storeId],
    );
    return r.rows[0]!.merchant_id;
  });
  await api(
    'PATCH',
    `/admin/stores/${branch.storeId}/admin-settings`,
    { deliveryMode: 'STORE_FIRST_THEN_PLATFORM' },
    token,
  );

  const phone = await unusedPhone();
  const person = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password: 'courier e2e passphrase',
    displayName: 'Store Rider Sami',
  });
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [person.userId]),
  );
  await api(
    'POST',
    `/merchant/merchants/${merchantId}/couriers/nominations`,
    { phone, allBranches: true, storeIds: [], vehicleType: 'MOTORCYCLE' },
    branch.ownerToken,
  );
  const nominations = await api<{ id: string }[]>(
    'GET',
    '/courier/nominations',
    undefined,
    person.accessToken,
  );
  await api('POST', `/courier/nominations/${nominations[0]!.id}/accept`, {}, person.accessToken);
  // A platform courier of the same city, to prove the two are told apart.
  const platform = await courierApplicant(branch.cityId);
  const row = page.getByTestId(`courier-${person.userId}`);

  await test.step('Operations sees a store courier with its employer and no cash limit', async () => {
    await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
    await page.getByRole('link', { name: 'Couriers' }).click();
    await expect(row).toContainText('Store Rider Sami');
    await expect(row.getByTestId('courier-kind')).toHaveAttribute('data-kind', 'MERCHANT');
    await expect(row).toContainText('Works for Crater Grill');
  });

  await test.step('the kind filter separates the two kinds', async () => {
    const platformRow = page.getByTestId(`courier-${platform.userId}`);
    await page.getByLabel('Courier kind').selectOption('PLATFORM');
    await expect(platformRow).toBeVisible();
    await expect(row).toHaveCount(0);
    await page.getByLabel('Courier kind').selectOption('MERCHANT');
    await expect(row).toBeVisible();
    await expect(platformRow).toHaveCount(0);
  });

  await test.step('Operations approves; no cash-limit action appears', async () => {
    await row.getByLabel('Reason (recorded in the audit log)').fill('Documents checked');
    await row.getByRole('button', { name: 'Approve' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('tab', { name: 'Approved' }).click();
    await expect(row.getByTestId('courier-status')).toHaveAttribute('data-status', 'APPROVED');
    await expect(row.getByRole('link', { name: 'Cash and limit' })).toHaveCount(0);
  });

  await test.step('the merchant sees the courier', async () => {
    const couriers = await api<{ courierId: string; status: string }[]>(
      'GET',
      `/merchant/merchants/${merchantId}/couriers`,
      undefined,
      branch.ownerToken,
    );
    expect(couriers).toContainEqual(
      expect.objectContaining({ courierId: person.userId, status: 'APPROVED' }),
    );
  });

  // The branch now has its own courier, so a new delivery waits for them first (not online here).
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  await escalate(orderId);
  const ref = `#${orderId.replace(/-/g, '').slice(-6).toUpperCase()}`;

  await test.step('staff give the waiting delivery to platform couriers', async () => {
    await page.getByRole('link', { name: 'Deliveries' }).click();
    const stuck = page.getByTestId(`escalated-${orderId}`);
    await expect(stuck.getByTestId('delivery-leg')).toHaveText('Store courier');
    await stuck.getByRole('button', { name: 'Assign a courier' }).click();
    await expect(stuck.getByTestId('picker-fits')).toContainText("Only the store's own couriers");
    await expect(stuck).toContainText('No courier of this store is online');

    await stuck.getByRole('button', { name: 'Give to platform couriers' }).click();
    const form = stuck.getByTestId('platform-leg-form');
    const confirm = form.getByRole('button', { name: 'Give to platform couriers' });
    await expect(confirm).toBeDisabled();
    await form.getByLabel('Why (recorded in the audit log)').fill('Store courier is away');
    await confirm.click();
    await expect(page.getByRole('status')).toHaveText(
      `Order ${ref} is now offered to platform couriers.`,
    );
  });

  await test.step('the order page shows the platform leg and no second move', async () => {
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId('delivery-leg')).toHaveAttribute('data-leg', 'PLATFORM');
    await expect(page.getByTestId('delivery-leg')).toContainText('Platform courier');
    await expect(page.getByRole('button', { name: 'Give to platform couriers' })).toHaveCount(0);
  });
});
