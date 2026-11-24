import { expect, request, test } from '@playwright/test';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL } from './env';

/**
 * One continuous staff journey through the real stack (browser → BFF → API → PostgreSQL).
 * Covers T-WEB-003 / T-AUTH-010 acceptance: login, mandatory MFA enrolment, HttpOnly session
 * cookie, CSRF rejection of cross-site server-function calls, an audited admin action with an
 * immediate effect at the API, and logout.
 */
test('staff sign in with MFA, suspend a customer, and sign out', async ({ page, context }) => {
  await test.step('anonymous visitors are sent to the login page', async () => {
    await page.goto('/users');
    await expect(page).toHaveURL(/\/login$/);
    // The submit button is disabled until React has hydrated (no native form submission).
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  });

  await test.step('a wrong password shows a generic error', async () => {
    await page.getByLabel('Email').fill(ADMIN_EMAIL);
    await page.getByLabel('Password').fill('not the right password');
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');
    // Regression: credentials must never end up in the URL (pre-hydration native GET submit).
    expect(page.url()).not.toContain('password');
  });

  await test.step('first sign-in requires MFA enrolment', async () => {
    await page.getByLabel('Password').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'Sign in' }).click();
    await expect(page).toHaveURL(/\/mfa\/setup$/);
    await page.getByRole('button', { name: 'Start setup' }).click();
    const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
    expect(secret).toMatch(/^[A-Z2-7]+$/);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await page.getByLabel('6-digit code from the app').fill(totp.generate());
    await page.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByTestId('recovery-codes').locator('li')).toHaveCount(10);
    await page.getByRole('link', { name: /continue/ }).click();
    await expect(page.getByTestId('roles')).toHaveText('SUPER_ADMIN');
  });

  await test.step('the session cookie is HttpOnly, SameSite=Strict and invisible to scripts', async () => {
    const cookie = (await context.cookies()).find((c) => c.name.includes('dp_admin_session'));
    expect(cookie).toBeDefined();
    expect(cookie?.httpOnly).toBe(true);
    expect(cookie?.sameSite).toBe('Strict');
    expect(cookie?.value).not.toContain('eyJ'); // sealed: no readable JWT
    expect(await page.evaluate(() => document.cookie)).not.toContain('dp_admin_session');
  });

  // A real customer created through the public API.
  const api = await request.newContext({ baseURL: API_URL });
  const phone = `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const registered = await api.post('/api/v1/auth/register', {
    data: { phone, password: 'customer passphrase one', displayName: 'E2E Customer' },
  });
  expect(registered.status()).toBe(201);
  const customer = (await registered.json()).data as { userId: string; accessToken: string };

  let serverFnUrl = '';
  await test.step('staff suspend the customer; the API cuts the customer off at once', async () => {
    await page.getByRole('link', { name: 'Users' }).click();
    await page.getByLabel('User ID').fill(customer.userId);
    await page.getByRole('button', { name: 'Look up' }).click();
    await expect(page.getByTestId('user-status')).toHaveText('ACTIVE');
    await page.getByLabel(/Reason/).fill('E2E fraud check');
    const suspendRequest = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().includes('/_serverFn/'),
    );
    await page.getByRole('button', { name: 'Suspend' }).click();
    serverFnUrl = (await suspendRequest).url();
    await expect(page.getByTestId('user-status')).toHaveText('SUSPENDED');

    const me = await api.get('/api/v1/me', {
      headers: { Authorization: `Bearer ${customer.accessToken}` },
    });
    expect(me.status()).toBe(401);
  });

  await test.step('cross-site calls to server functions are rejected (CSRF)', async () => {
    const cookies = await context.cookies();
    const cookieHeader = cookies.map((c) => `${c.name}=${c.value}`).join('; ');
    const attacker = await request.newContext();
    const forged = await attacker.post(serverFnUrl, {
      headers: {
        cookie: cookieHeader,
        origin: 'https://evil.example',
        'sec-fetch-site': 'cross-site',
        'content-type': 'application/json',
      },
      data: { data: { userId: customer.userId } },
    });
    expect(forged.status()).toBe(403);
    await attacker.dispose();
  });

  await test.step('sign out ends the session', async () => {
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    await page.goto('/');
    await expect(page).toHaveURL(/\/login$/);
  });

  await api.dispose();
});
