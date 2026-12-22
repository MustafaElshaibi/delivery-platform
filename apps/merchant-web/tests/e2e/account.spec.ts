import { expect, test } from '@playwright/test';
import { seedOrderingBranch, signIn } from './helpers';

/**
 * Account security (T-SEC-007): the owner sees the signed-in devices, signs the others out and
 * changes the password; a wrong current password is shown on its field and keeps the session.
 */
test('the owner ends other sessions and changes the password', async ({ page, browser }) => {
  test.setTimeout(90_000);
  const password = 'walnut e2e passphrase 1';
  const branch = await seedOrderingBranch(password);
  const elsewhere = await browser.newPage();
  await signIn(elsewhere, branch.ownerEmail, password);
  await expect(elsewhere.getByTestId('signed-in-as')).toBeVisible();
  await signIn(page, branch.ownerEmail, password);
  await page.getByRole('link', { name: 'Account security' }).click();

  await test.step('sign out the other devices', async () => {
    const sessions = page.getByTestId('sessions');
    await expect(sessions.getByText('This device', { exact: true })).toHaveCount(1);
    await page.getByRole('button', { name: 'Sign out all other devices' }).click();
    await expect(sessions.getByRole('listitem')).toHaveCount(1);
    await elsewhere.reload();
    await expect(elsewhere).toHaveURL(/\/login$/);
  });

  const current = page.getByLabel('Current password');
  const next = page.getByLabel('New password', { exact: true });
  const repeat = page.getByLabel('Repeat the new password');
  const submit = page.getByRole('button', { name: 'Change password' });

  await test.step('a wrong current password is shown, and the session stays', async () => {
    await current.fill('not the password at all');
    await next.fill('chestnut e2e passphrase 2');
    await repeat.fill('chestnut e2e passphrase 2');
    await submit.click();
    await expect(page.getByText('The current password was not accepted.')).toBeVisible();
    await page.reload();
    await expect(page.getByTestId('sessions')).toBeVisible();
  });

  await test.step('change it', async () => {
    await current.fill(password);
    await next.fill('chestnut e2e passphrase 2');
    await repeat.fill('chestnut e2e passphrase 2');
    await submit.click();
    await expect(page.getByRole('status')).toContainText('Password changed.');
    await expect(current).toHaveValue('');
  });
  await elsewhere.close();
});
