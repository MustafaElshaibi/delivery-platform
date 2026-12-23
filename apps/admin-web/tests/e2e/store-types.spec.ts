import { randomInt } from 'node:crypto';
import { expect, test } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { api, seedDeliveryBranch, withDb } from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD } from './env';
import { nextCode } from './finance-seed';
import { signIn } from './helpers';
import { seedingAdmin } from './refunds-seed';

/**
 * Store types as data (T-MERCHANT-007, D-068): browser → BFF → API → PostgreSQL. A type that did
 * not exist is added, switched on in a market and used for a branch, without any code change.
 */

/** A super administrator for the browser, enrolled through the API (the CLI makes only one). */
async function browserAdmin() {
  const email = `types-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Store types', 'ACTIVE', now(), now()
         FROM users WHERE email = $2
       RETURNING id`,
      [email, ADMIN_EMAIL],
    );
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'SUPER_ADMIN')`, [
      created.rows[0]!.id,
    ]);
  });
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const enrolment = await api<{ secret: string }>(
    'POST',
    '/me/mfa/totp/enroll',
    {},
    login.accessToken,
  );
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enrolment.secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
  return { email, totp };
}

test('a new store type is added, switched on in a market and used for a branch', async ({
  page,
}) => {
  test.setTimeout(120_000);
  await seedingAdmin();
  const seeded = await seedDeliveryBranch();
  const { merchantId, marketCode } = await withDb(async (db) => {
    const found = await db.query<{ merchantId: string; marketCode: string }>(
      `SELECT m.id AS "merchantId", k.code AS "marketCode"
         FROM stores s JOIN merchants m ON m.id = s.merchant_id
         JOIN markets k ON k.id = m.market_id
        WHERE s.id = $1`,
      [seeded.storeId],
    );
    return found.rows[0]!;
  });
  const run = randomInt(0, 1e9);
  const code = `FLOWERS_${run}`;
  const name = `Flowers ${run}`;

  const admin = await browserAdmin();
  // The first page of a run waits for the dev server to compile the app on demand.
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 45_000 });
  await signIn(page, admin.email, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/, { timeout: 30_000 });
  await page.getByLabel('6-digit code').fill(await nextCode(admin.email, admin.totp));
  await page.getByRole('button', { name: 'Verify' }).click();

  await test.step('adds the type', async () => {
    await page.getByRole('link', { name: 'Store types' }).click();
    await expect(page.getByRole('heading', { name: 'Store types', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Add type' })).toBeEnabled();
    const form = page.getByTestId('add-store-type');
    await form.getByLabel('Code (capital letters; never changes)').fill(code);
    await form.getByLabel('Name', { exact: true }).fill(name);
    await form.getByLabel('Arabic name').fill('ورود');
    await form.getByLabel('Icon').selectOption('flowers');
    await form.getByRole('button', { name: 'Add type' }).click();
    await expect(page.getByTestId(`store-type-${code}`)).toContainText('0 branch(es)');
  });

  await test.step('switches it on in the market', async () => {
    const card = page.getByTestId(`store-type-${code}`);
    await card.getByRole('button', { name: /^Markets/ }).click();
    const market = card.getByTestId(`type-market-${marketCode}`);
    const box = market.getByRole('checkbox');
    await expect(box).not.toBeChecked();
    await box.click();
    await expect(box).toBeChecked();
  });

  await test.step('creates a branch of it', async () => {
    await page.goto(`/merchants/${merchantId}`);
    await expect(page.getByRole('button', { name: 'Create branch' })).toBeVisible();
    await page.getByLabel('Branch name').fill('Petals');
    await page.getByLabel('Kind').selectOption({ label: name });
    await page.getByLabel('City', { exact: true }).selectOption({ index: 1 });
    await page.getByLabel('Address and landmark').fill('Queen Arwa Street, near the post office');
    await page.getByLabel('Latitude').fill('12.7797');
    await page.getByLabel('Longitude').fill('45.0367');
    await page.getByRole('button', { name: 'Create branch' }).click();
    await expect(page.getByTestId('branch-Petals')).toContainText(name);
  });
});
