import { expect, type Page } from '@playwright/test';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { withDb } from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';
import { signIn } from './helpers';

/** A staff account with one role, sharing the bootstrap administrator's test password. */
export async function staffAccount(role: 'SUPER_ADMIN' | 'OPS_ADMIN'): Promise<string> {
  const email = `courier-staff-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'E2E staff', 'ACTIVE', now(), now()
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

/** Signs an Operations account in for the first time, which includes setting up MFA. */
export async function operationsSignIn(
  page: Page,
  email: string,
  role: 'SUPER_ADMIN' | 'OPS_ADMIN' = 'OPS_ADMIN',
): Promise<void> {
  await signIn(page, email, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/setup$/);
  await page.getByRole('button', { name: 'Start setup' }).click();
  const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
  await page.getByLabel('6-digit code from the app').fill(totp.generate());
  await page.getByRole('button', { name: 'Activate' }).click();
  await page.getByRole('link', { name: /continue/ }).click();
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', role);
}
