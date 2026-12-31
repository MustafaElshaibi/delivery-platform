import { expect, test } from '@playwright/test';
import {
  adminInvite,
  deliverInvitationCode,
  existingCustomer,
  seedMerchant,
  signIn,
} from './helpers';

/**
 * T-AUTH-019 (D-022) through the real stack: someone who already has an account (here a
 * customer) is invited to a merchant. The new-account form sends them to "I already have an
 * account"; their password and the code sent to the invited email make them a member, and they
 * then sign in to the portal with their usual email and password.
 */
test('an existing account joins a merchant with its password and an emailed code', async ({
  page,
}) => {
  const seeded = await seedMerchant();
  const account = await existingCustomer();
  const token = await adminInvite(seeded.merchantId, account.email);

  await test.step('the account cannot sign in to the portal before it is a member', async () => {
    await signIn(page, account.email, account.password);
    await expect(page.getByRole('alert')).toContainText('no active merchant membership');
  });

  await test.step('the new-account form points to the existing account', async () => {
    await page.goto(`/accept-invitation#code=${token}`);
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await expect(page.getByLabel('Invitation code')).toHaveValue(token);
    await page.getByLabel('Your name').fill('Existing customer');
    await page.getByLabel('New password').fill('another e2e passphrase');
    await page.getByLabel('Repeat password').fill('another e2e passphrase');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toContainText(
      'An account with this email already exists',
    );
    await expect(page.getByRole('button', { name: 'I already have an account' })).toHaveAttribute(
      'aria-pressed',
      'true',
    );
    await expect(page.getByLabel('Invitation code')).toHaveValue(token); // kept
  });

  await test.step('a wrong password is refused; the right one sends a code', async () => {
    await page.getByLabel('Password of your account').fill('not the right password');
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
    await page.getByLabel('Password of your account').fill(account.password);
    await page.getByRole('button', { name: 'Send code' }).click();
    await expect(page.getByRole('status')).toContainText('We sent a 6-digit code');
  });

  await test.step('the code from the email makes the account a member', async () => {
    const code = await deliverInvitationCode(account.email);
    await page.getByLabel('Code from the email').fill(code === '000000' ? '000001' : '000000');
    await page.getByRole('button', { name: 'Join the merchant' }).click();
    await expect(page.getByRole('alert')).toContainText('The code is wrong');
    await page.getByLabel('Code from the email').fill(code);
    await page.getByRole('button', { name: 'Join the merchant' }).click();
    await expect(page.getByRole('status')).toHaveText(
      'You have joined the merchant. Sign in with your usual email and password.',
    );
  });

  await test.step('they sign in with their usual email and password', async () => {
    await signIn(page, account.email, account.password);
    await expect(page.getByRole('heading', { name: 'My branches' })).toBeVisible();
    await expect(page.getByRole('heading', { name: seeded.merchantName })).toBeVisible();
  });
});
