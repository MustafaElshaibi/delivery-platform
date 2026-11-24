import { expect, request, test } from '@playwright/test';
import { randomInt } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL } from './env';
import { latestResetCode, signIn } from './helpers';

// The tests share the super administrator's authenticator, enrolled by the first test.
test.describe.configure({ mode: 'serial' });
let adminTotp: OTPAuth.TOTP | undefined;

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
    adminTotp = totp;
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

/**
 * T-WEB-006 (staff part) + reset flow: a super administrator creates an Operations staff member;
 * the person sets a password with the emailed code, must enrol MFA, and then has exactly the
 * Operations permissions — no staff management, no platform-role grants, but courier onboarding.
 */
test('super admin creates staff who sets a password and gets least privilege', async ({ page }) => {
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  const totp = adminTotp!;
  const staffEmail = `ops-${randomInt(0, 1e9)}@example.test`;
  const staffPassword = 'ops staff long passphrase';

  await test.step('the super admin signs in with a fresh TOTP code', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    // Next time step: the first test already used the current one (replay protection).
    await page.getByLabel('6-digit code').fill(totp.generate({ timestamp: Date.now() + 30_000 }));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('roles')).toHaveText('SUPER_ADMIN');
  });

  await test.step('creates an Operations staff account', async () => {
    await page.getByRole('link', { name: 'Staff' }).click();
    await expect(page.getByRole('button', { name: 'Create account' })).toBeEnabled();
    await page.getByLabel('Work email').fill(staffEmail);
    await page.getByLabel('Name').fill('Ops Person');
    await page.getByLabel('Role').selectOption('OPS_ADMIN');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('status')).toContainText(`Account created for ${staffEmail}`);

    // Duplicate email is refused with a clear message.
    await page.getByLabel('Work email').fill(staffEmail);
    await page.getByLabel('Name').fill('Duplicate');
    await page.getByRole('button', { name: 'Create account' }).click();
    await expect(page.getByRole('alert')).toHaveText('An account with this email already exists.');
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  await test.step('the new staff member sets a password with the emailed code', async () => {
    // The new account cannot sign in before setting a password.
    await signIn(page, staffEmail, staffPassword);
    await expect(page.getByRole('alert')).toHaveText('Email or password is incorrect.');

    await page.getByRole('link', { name: /Forgot your password/ }).click();
    await expect(page.getByRole('button', { name: 'Send code' })).toBeEnabled();
    await page.getByLabel('Email').fill(staffEmail);
    await page.getByRole('button', { name: 'Send code' }).click();
    const code = await latestResetCode(staffEmail);

    await page.getByLabel('6-digit code').fill(code === '000000' ? '111111' : '000000');
    await page.getByLabel('New password', { exact: true }).fill(staffPassword);
    await page.getByLabel('Repeat new password').fill(staffPassword);
    await page.getByRole('button', { name: 'Set password' }).click();
    await expect(page.getByRole('alert')).toHaveText(
      'The code is wrong or has expired. Request a new one.',
    );

    await page.getByLabel('6-digit code').fill(code);
    await page.getByRole('button', { name: 'Set password' }).click();
    await expect(page.getByRole('status')).toContainText('Your password has been set');
  });

  await test.step('first sign-in requires MFA enrolment; the console shows least privilege', async () => {
    await signIn(page, staffEmail, staffPassword);
    await expect(page).toHaveURL(/\/mfa\/setup$/);
    await page.getByRole('button', { name: 'Start setup' }).click();
    const secret = (await page.getByTestId('mfa-secret').textContent())?.trim() ?? '';
    const staffTotp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await page.getByLabel('6-digit code from the app').fill(staffTotp.generate());
    await page.getByRole('button', { name: 'Activate' }).click();
    await page.getByRole('link', { name: /continue/ }).click();
    await expect(page.getByTestId('roles')).toHaveText('OPS_ADMIN');
    await expect(page.getByRole('link', { name: 'Staff' })).toHaveCount(0);
    await page.goto('/staff');
    await expect(page).toHaveURL(/\/$/); // navigation guard; the API refuses regardless
  });

  await test.step('Operations cannot grant platform roles but can onboard a courier', async () => {
    const api = await request.newContext({ baseURL: API_URL });
    const registered = await api.post('/api/v1/auth/register', {
      data: {
        phone: `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`,
        password: 'customer passphrase two',
        displayName: 'Future Courier',
      },
    });
    const customerId = ((await registered.json()).data as { userId: string }).userId;
    await api.dispose();

    await page.goto(`/users?id=${customerId}`);
    await expect(page.getByTestId('user-status')).toHaveText('ACTIVE');
    await page.getByLabel('Grant role').selectOption('SUPER_ADMIN');
    await page.getByRole('button', { name: 'Grant' }).click();
    await expect(page.getByRole('alert')).toHaveText('You do not have permission to do this.');

    await page.getByLabel('Grant role').selectOption('COURIER');
    await page.getByRole('button', { name: 'Grant' }).click();
    await expect(page.getByTestId('user-roles')).toContainText('Courier');
  });
});
