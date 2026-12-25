import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import {
  api,
  merchantAction,
  orderRefOf,
  placeOrder,
  seedDeliveryBranch,
  setSeedToken,
  withDb,
} from './delivery-seed';
import { ADMIN_PASSWORD } from './env';
import { operationsSignIn, staffAccount } from './staff';

/** Operations sees the orders a store has not answered, and can call it (T-ORDER-016). */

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

test('unanswered orders are listed, the overdue first, with the store phone', async ({ page }) => {
  test.setTimeout(150_000);
  setSeedToken(await seedingToken());
  const branch = await seedDeliveryBranch();
  await api(
    'PATCH',
    `/merchant/stores/${branch.storeId}`,
    { phone: '+967770123456' },
    branch.ownerToken,
  );
  const recent = await placeOrder(branch);
  const overdue = await placeOrder(branch);
  await withDb(async (db) => {
    // Due first too: the list is read while the orders of other journeys may also wait.
    await db.query(
      "UPDATE orders SET reminder_at = now() - interval '1 second', acceptance_deadline = now() + interval '3 minutes' WHERE id = $1",
      [overdue],
    );
    await db.query(
      "UPDATE orders SET acceptance_deadline = now() + interval '4 minutes' WHERE id = $1",
      [recent],
    );
  });

  await operationsSignIn(page, await staffAccount('OPS_ADMIN'));
  await page.goto('/orders');
  const list = page.getByTestId('waiting-orders');
  await expect(list.getByRole('heading', { name: 'Waiting for the store' })).toBeVisible();

  const first = list.getByTestId(`waiting-order-${overdue}`);
  await expect(first).toContainText(await orderRefOf(overdue));
  await expect(first).toContainText(branch.storeName);
  await expect(first).toContainText(/[0-2]:\d\d/);
  await expect(first).toContainText('Overdue');
  await expect(first.getByRole('link', { name: '+967770123456' })).toHaveAttribute(
    'href',
    'tel:+967770123456',
  );
  await expect(list.getByTestId(`waiting-order-${recent}`)).toContainText('Not yet due');
  const order = await list
    .locator('tbody tr')
    .evaluateAll((rows) => rows.map((row) => row.getAttribute('data-testid')));
  expect(order.indexOf(`waiting-order-${overdue}`)).toBeLessThan(
    order.indexOf(`waiting-order-${recent}`),
  );

  await test.step('an answered order leaves the list by itself', async () => {
    await merchantAction(branch, overdue, 'accept', 'PLACED');
    await expect(first).toHaveCount(0, { timeout: 20_000 });
    await expect(list.getByTestId(`waiting-order-${recent}`)).toBeVisible();
    await merchantAction(branch, recent, 'accept', 'PLACED');
  });
});
