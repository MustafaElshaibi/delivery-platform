import { expect, request, test } from '@playwright/test';
import { randomInt } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL } from './env';
import {
  adminApiToken,
  answerCashWrong,
  courierApplicant,
  courierOnline,
  courierStep,
  escalate,
  merchantAction,
  placeOrder,
  reviewOrder,
  seedDeliveryBranch,
  withDb,
  api as seedApi,
  setSeedToken,
  unusedPhone,
  uploadPicture,
  orderRefOf,
} from './delivery-seed';
import {
  confirmStepUp,
  createFinanceStaff,
  type FinanceStaff,
  type FinanceWorld,
  financeSignIn,
  localNow,
  makeStale,
  nextCode,
  seedFinanceWorld,
  waitForStatement,
} from './finance-seed';
import { choose, latestResetCode, openPage, signIn } from './helpers';

// The tests share the super administrator's authenticator, enrolled by the first test.
test.describe.configure({ mode: 'serial' });
let adminTotp: OTPAuth.TOTP | undefined;
// The Operations account created by the second test, reused by the geography journey.
let opsAccount: { email: string; password: string; totp: OTPAuth.TOTP } | undefined;
// The delivery market seeded by the courier journey, reused by the courier pay journey.
let deliveryMarket: { label: string; code: string } | undefined;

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
    // The submit button is disabled until React has hydrated (no native form submission). The
    // first page of the run waits for the dev server to compile the app on demand: allow longer.
    await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled({ timeout: 30_000 });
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
    await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'SUPER_ADMIN');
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
  const phone = await unusedPhone();
  const registered = await api.post('/api/v1/auth/register', {
    data: { phone, password: 'meadow passphrase one', displayName: 'E2E Customer' },
  });
  expect(registered.status()).toBe(201);
  const customer = (await registered.json()).data as { userId: string; accessToken: string };

  await test.step('staff end the customer’s sessions without suspending the account', async () => {
    await openPage(page, 'Users');
    await choose(page, 'user-account', customer.userId, phone.slice(-4));
    const section = page.getByTestId('end-sessions');
    await section.getByLabel(/Why are you ending them/).fill('E2E lost phone');
    await section.getByRole('button', { name: 'End all sessions' }).click();
    await expect(section.getByRole('status')).toBeVisible();
    await expect(page.getByTestId('user-status')).toHaveAttribute('data-status', 'ACTIVE');
    const me = await api.get('/api/v1/me', {
      headers: { Authorization: `Bearer ${customer.accessToken}` },
    });
    expect(me.status()).toBe(401);
  });

  await test.step('a super admin resets a lost second factor after checking who it is', async () => {
    const login = await api.post('/api/v1/auth/login', {
      data: { identifier: phone, password: 'meadow passphrase one', clientType: 'CUSTOMER_APP' },
    });
    const token = ((await login.json()).data as { accessToken: string }).accessToken;
    const headers = { Authorization: `Bearer ${token}` };
    const enrolled = await api.post('/api/v1/me/mfa/totp/enroll', { headers });
    const secret = ((await enrolled.json()).data as { secret: string }).secret;
    const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
    const activated = await api.post('/api/v1/me/mfa/totp/activate', { headers, data: { code } });
    expect(activated.status()).toBe(200);

    await page.reload();
    const section = page.getByTestId('mfa-reset');
    const reset = section.getByRole('button', { name: 'Reset second factor' });
    await section.getByLabel(/Reason/).fill('E2E lost authenticator');
    await expect(reset).toBeDisabled(); // no identity check chosen yet
    await section.getByLabel('How you checked who they are').selectOption('IN_PERSON');
    await reset.click();
    await expect(section.getByRole('status')).toContainText('removed');
    expect((await api.get('/api/v1/me', { headers })).status()).toBe(401);
  });

  let serverFnUrl = '';
  await test.step('staff suspend the customer; the API cuts the customer off at once', async () => {
    await openPage(page, 'Users');
    // The page still shows this customer until the menu has opened it afresh.
    await expect(page.getByTestId('user-status')).toHaveCount(0);
    await choose(page, 'user-account', customer.userId, phone.slice(-4));
    await expect(page.getByTestId('user-status')).toHaveAttribute('data-status', 'ACTIVE');
    // D-021: the customer's no-show review state is shown.
    await expect(page.getByTestId('cash-block-status')).toHaveAttribute('data-blocked', 'false');
    await page.getByLabel(/Reason/).fill('E2E fraud check');
    const suspendRequest = page.waitForRequest(
      (r) => r.method() === 'POST' && r.url().includes('/_serverFn/'),
    );
    await page.getByRole('button', { name: 'Suspend' }).click();
    serverFnUrl = (await suspendRequest).url();
    await expect(page.getByTestId('user-status')).toHaveAttribute('data-status', 'SUSPENDED');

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
    await page.evaluate(() => Object.assign(window, { readInThisSession: true }));
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
    // A new page, so nothing of the signed-in one is left in memory (ASVS 14.3.1).
    expect(await page.evaluate(() => 'readInThisSession' in window)).toBe(false);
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
  test.setTimeout(120_000); // signing in waits for a new code, then every settings page
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  const totp = adminTotp!;
  const staffEmail = `ops-${randomInt(0, 1e9)}@example.test`;
  const staffPassword = 'ops long e2e passphrase';

  await test.step('the super admin signs in with a fresh TOTP code', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    // Next time step: the first test already used the current one (replay protection).
    await page.getByLabel('6-digit code').fill(totp.generate({ timestamp: Date.now() + 30_000 }));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'SUPER_ADMIN');
  });

  await test.step('adds a country, then its region, market and city (T-GEO-013)', async () => {
    const code = `nc-${randomInt(0, 1e9)}`;
    await openPage(page, 'Geography');
    const form = page.getByTestId('add-country');
    const country = form.getByLabel('New country');
    await expect(country.locator('option').nth(1)).toBeAttached();
    // The next country nobody added yet, with one time zone: this database is reused.
    const iso = await country.evaluate((el: HTMLSelectElement) => {
      const oneZone = ['EG', 'JO', 'IQ', 'LB', 'DJ', 'ET', 'SD', 'TR', 'PK', 'IN', 'KE', 'SO'];
      const left = [...el.options].map((o) => o.value).filter(Boolean);
      return oneZone.find((c) => left.includes(c)) ?? null;
    });
    if (iso) {
      await country.selectOption(iso);
      await expect(form.getByLabel('Country name (Arabic)')).not.toHaveValue('');
      await form.getByRole('button', { name: 'Add a country' }).click();
      await expect(form.getByRole('status')).toContainText('added (inactive)');
      // A long Geography page (a reused test database holds many markets) can be slow.
      await expect(page.getByTestId(`country-${iso}`)).toBeVisible({ timeout: 30_000 });
      await expect(country.locator(`option[value="${iso}"]`)).toHaveCount(0);
    } else {
      await page.getByTestId('country-EG').getByRole('button', { name: 'Regions' }).click();
    }
    const added = iso ?? 'EG';
    const regions = page.getByTestId(`regions-${added}`);
    await regions.getByLabel('Region code').fill(code);
    await regions.getByLabel('Region name (English)').fill('Capital');
    await regions.getByLabel('Region name (Arabic)').fill('العاصمة');
    await regions.getByRole('button', { name: 'Add region' }).click();
    await expect(regions.getByTestId(`region-${code}`)).toBeVisible({ timeout: 30_000 });

    await page.getByLabel('Market code').fill(code);
    await page.getByLabel('Market name').fill('New country (E2E)');
    await page.getByLabel('Currency', { exact: true }).selectOption('JOD');
    await expect(page.getByText('Cash amounts are rounded to 0.100 JOD.')).toBeVisible();
    await page.getByLabel('Country', { exact: true }).selectOption(added);
    await page.getByRole('button', { name: 'Create market' }).click();
    await expect(page.getByTestId(`market-${code}`)).toBeVisible({ timeout: 30_000 });

    await page.getByLabel('City code').fill(code);
    await page.getByLabel('English name', { exact: true }).fill('Capital');
    await page.getByLabel('Arabic name', { exact: true }).fill('العاصمة');
    await page.getByLabel('Market', { exact: true }).selectOption({ label: `${code} (JOD)` });
    // The country's only time zone is filled in.
    await expect(page.getByLabel('Time zone', { exact: true })).not.toHaveValue('');
    await page
      .getByLabel('Region', { exact: true })
      .selectOption({ label: `Capital (${code}) (inactive)` });
    await page.getByRole('button', { name: 'Create city' }).click();
    const city = page.getByTestId(`city-${code}`);
    await expect(city).toBeVisible({ timeout: 30_000 });

    // Misspelt names are corrected in place; the codes stay (T-GEO-014).
    const rename = page.getByTestId('rename-form');
    await city.getByRole('button', { name: 'Rename' }).click();
    await expect(rename.getByRole('button', { name: 'Save' })).toBeDisabled();
    await rename.getByLabel('English name').fill('Capital City');
    await rename.getByLabel('Arabic name').fill('مدينة العاصمة');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(rename).toHaveCount(0, { timeout: 30_000 });
    await expect(city).toContainText('Capital City');
    await expect(city).toContainText('مدينة العاصمة');
    await regions.getByTestId(`region-${code}`).getByRole('button', { name: 'Rename' }).click();
    await rename.getByLabel('English name').fill('Capital Region');
    await rename.getByRole('button', { name: 'Save' }).click();
    await expect(regions.getByTestId(`region-${code}`)).toContainText('Capital Region', {
      timeout: 30_000,
    });
    const countryRow = page.getByTestId(`country-${added}`);
    await countryRow.getByRole('button', { name: 'Rename' }).click();
    const named = await rename.getByLabel('English name').inputValue();
    for (const name of [`Country ${code}`, named]) {
      if ((await rename.count()) === 0) {
        await countryRow.getByRole('button', { name: 'Rename' }).click();
      }
      await rename.getByLabel('English name').fill(name);
      await rename.getByRole('button', { name: 'Save' }).click();
      await expect(rename).toHaveCount(0, { timeout: 30_000 });
      await expect(countryRow).toContainText(name);
    }
  });

  await test.step('activation asks for a reason and checks readiness (D-004, session 28)', async () => {
    const marketCode = `sa-${randomInt(0, 1e9)}`;
    await openPage(page, 'Geography');
    await expect(page.getByRole('button', { name: 'Create market' })).toBeEnabled();
    await page.getByLabel('Market code').fill(marketCode);
    await page.getByLabel('Market name').fill('Readiness (E2E)');
    await page.getByLabel('Currency', { exact: true }).selectOption('YER');
    await expect(page.getByText('Cash amounts are rounded to 1.00 YER.')).toBeVisible();
    await page.getByLabel('Country', { exact: true }).selectOption('YE');
    await page.getByRole('button', { name: 'Create market' }).click();
    const market = page.getByTestId(`market-${marketCode}`);
    // Cancelling the reason prompt changes nothing.
    page.once('dialog', (d) => void d.dismiss());
    await market.getByRole('button', { name: 'Activate' }).click();
    await expect(market.getByTestId('market-status')).toHaveAttribute('data-status', 'INACTIVE');
    // With a reason, the API checks readiness: Finance has not configured this market.
    page.once('dialog', (d) => void d.accept('Pilot launch'));
    await market.getByRole('button', { name: 'Activate' }).click();
    await expect(page.getByRole('alert')).toContainText('The market is not ready to be activated');
    await expect(page.getByRole('alert')).toContainText('courier cash limit');
    await expect(market.getByTestId('market-status')).toHaveAttribute('data-status', 'INACTIVE');
    // What is missing, and where to set it (T-WEB-021).
    await market.getByRole('button', { name: 'What is missing?' }).click();
    const readiness = page.getByTestId('market-readiness');
    await expect(readiness.getByTestId('readiness-country')).toHaveAttribute('data-ok', 'true');
    for (const key of ['cashLimit', 'deliveryFee', 'commission', 'courierPayout']) {
      await expect(readiness.getByTestId(`readiness-${key}`)).toHaveAttribute('data-ok', 'false');
    }
    await expect(
      readiness.getByTestId('readiness-deliveryFee').getByRole('link', { name: 'Set it up' }),
    ).toHaveAttribute('href', /\/delivery-fees\?marketId=/);
    // On a phone the table scrolls sideways, but the list stays inside the screen.
    const size = page.viewportSize()!;
    await page.setViewportSize({ width: 390, height: 844 });
    await expect(async () => {
      const box = (await readiness.boundingBox())!;
      expect(box.x).toBeGreaterThanOrEqual(0);
      expect(box.x + box.width).toBeLessThanOrEqual(390);
    }).toPass({ timeout: 10_000 });
    await page.setViewportSize(size);
    // The name replaces the list under the row.
    await market.getByRole('button', { name: 'Rename' }).click();
    await expect(readiness).toHaveCount(0);
    await page.getByTestId('rename-form').getByLabel('Name', { exact: true }).fill('Renamed (E2E)');
    await page.getByTestId('rename-form').getByRole('button', { name: 'Save' }).click();
    await expect(market).toContainText('Renamed (E2E)', { timeout: 30_000 });
    await market.getByRole('button', { name: 'What is missing?' }).click();
    await readiness
      .getByTestId('readiness-cashLimit')
      .getByRole('link', { name: 'Set it up' })
      .click();
    await expect(page).toHaveURL(/\/policies\?.*subjectId=/, { timeout: 30_000 });
    await expect(page.getByRole('heading', { name: 'Policies', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    // Leaving a long page can be slow.
    await openPage(page, 'Staff');
    await expect(page.getByRole('heading', { name: 'Staff', exact: true })).toBeVisible({
      timeout: 30_000,
    });
  });

  await test.step('chooses a tile provider and switches it on (T-GEO-010)', async () => {
    await openPage(page, 'Maps');
    const tiles = page.getByTestId('map-tiles');
    await tiles.getByLabel('Provider').selectOption('self_hosted');
    await tiles.getByLabel('Switched on').check();
    await tiles.getByLabel(/^Tile address/).fill('https://tile.openstreetmap.org/{z}/{x}/{y}.png');
    await tiles.getByLabel('Attribution to show').fill('E2E attribution');
    await page.getByLabel('Reason for the change').fill('E2E map provider');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('alert')).toBeVisible();
    await tiles.getByLabel(/^Tile address/).fill('https://tiles.example.com/{z}/{x}/{y}.png');
    const design = page.getByTestId('map-design');
    await expect(design).toContainText('This choice has no effect yet');
    await tiles
      .getByLabel(/^Tile address/)
      .fill('https://tiles.example.com/{design}/{z}/{x}/{y}.png');
    await expect(design).not.toContainText('no effect yet');
    await design.getByRole('radio', { name: /^Delivery/ }).check();
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByRole('status')).toHaveText('Map settings saved.');
    await expect(page.getByTestId('maps-history')).toContainText('E2E map provider');
    // Put it back so that the public answer stays "no tiles" for other runs.
    await tiles.getByLabel('Switched on').uncheck();
    await page.getByLabel('Reason for the change').fill('E2E map provider off');
    await page.getByRole('button', { name: 'Save' }).click();
    await expect(page.getByTestId('maps-history')).toContainText('E2E map provider off');
  });

  await test.step('sets Wassel branding with a logo uploaded to storage (T-BRAND-001)', async () => {
    await openPage(page, 'Branding');
    await expect(page.getByRole('heading', { name: 'Branding', exact: true })).toBeVisible({
      timeout: 30_000,
    });
    await expect(page.getByLabel('Platform name (English)')).toHaveValue(/Wassel/);
    // The colours and pictures are the ones the platform really uses (T-BRAND-004).
    await expect(page.getByLabel('Primary colour').first()).toHaveValue('#D13B00');
    for (const picture of await page.getByTestId('brand-files').getByRole('img').all()) {
      await picture.scrollIntoViewIfNeeded();
      await expect
        .poll(() => picture.evaluate((img: HTMLImageElement) => img.naturalWidth))
        .toBeGreaterThan(0);
    }
    const saved = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Download Arabic logo PNG' }).click();
    expect((await saved).suggestedFilename()).toBe('wassel-logo-ar.png');
    const logo = page.getByTestId('logo-logoLightFileId');
    // An earlier run leaves a logo behind, so its <img> is visible before the upload even starts.
    // Wait for the file to reach storage; the input then stays disabled until the API has checked
    // it. Otherwise "Save" can race with the in-flight upload.
    const stored = page.waitForResponse((r) => r.request().method() === 'PUT');
    await logo.getByLabel(/Upload/).setInputFiles({
      name: 'wassel.png',
      mimeType: 'image/png',
      buffer: Buffer.from(
        'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
        'base64',
      ),
    });
    expect((await stored).ok()).toBe(true);
    await expect(logo.getByLabel(/Upload/)).toBeEnabled();
    // Not the built-in logo any more.
    await expect(logo.getByRole('button', { name: 'Remove' })).toBeVisible();
    await expect(logo.getByRole('img')).not.toHaveAttribute('src', /logo-en-light/, {
      timeout: 15_000,
    });
    await page.getByLabel('Platform name (English)').fill('Wassel E2E');
    await page.getByLabel('Reason for the change').fill('E2E branding check');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Branding saved.');
    await expect(page.getByTestId('branding-preview')).toContainText('Wassel E2E');
    await expect(page.getByTestId('branding-history')).toContainText('E2E branding check');
    // The public branding follows at once, logo included, for anyone.
    const api = await request.newContext();
    const pub = (await (await api.get(`${API_URL}/api/v1/branding`)).json()) as {
      data: { name: { en: string }; assets: { logoLight: string | null } };
    };
    expect(pub.data.name.en).toBe('Wassel E2E');
    expect(pub.data.assets.logoLight).not.toBeNull();
    expect((await api.get(pub.data.assets.logoLight!)).status()).toBe(200);
    // Put the name back for later runs.
    await page.getByLabel('Platform name (English)').fill('Wassel');
    await page.getByLabel('Reason for the change').fill('E2E restore');
    await page.getByRole('button', { name: 'Save', exact: true }).click();
    await expect(page.getByRole('status')).toHaveText('Branding saved.');
    await api.dispose();
  });

  await test.step('creates an Operations staff account', async () => {
    await openPage(page, 'Staff');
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
    opsAccount = { email: staffEmail, password: staffPassword, totp: staffTotp };
    await page.getByLabel('6-digit code from the app').fill(staffTotp.generate());
    await page.getByRole('button', { name: 'Activate' }).click();
    await page.getByRole('link', { name: /continue/ }).click();
    await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'OPS_ADMIN');
    await expect(page.locator('a[href="/staff"]')).toHaveCount(0);
    await page.goto('/staff');
    await expect(page).toHaveURL(/\/$/); // navigation guard; the API refuses regardless
  });

  await test.step('Operations cannot grant platform roles but can onboard a courier', async () => {
    const api = await request.newContext({ baseURL: API_URL });
    const registered = await api.post('/api/v1/auth/register', {
      data: {
        phone: await unusedPhone(),
        password: 'meadow passphrase two',
        displayName: 'Future Courier',
      },
    });
    const customerId = ((await registered.json()).data as { userId: string }).userId;
    await api.dispose();

    await page.goto(`/users?id=${customerId}`);
    await expect(page.getByTestId('user-status')).toHaveAttribute('data-status', 'ACTIVE');
    await page.getByLabel('Grant role').selectOption('SUPER_ADMIN');
    await page.getByRole('button', { name: 'Grant' }).click();
    await expect(page.getByRole('alert')).toHaveText('You do not have permission to do this.');

    await page.getByLabel('Grant role').selectOption('COURIER');
    await page.getByRole('button', { name: 'Grant' }).click();
    await expect(page.getByTestId('user-roles')).toContainText('Courier');
  });
});

/**
 * T-GEO-001 screens + D-017c: Operations staff create a city and a service area by pasting
 * GeoJSON, see API validation errors in plain language, and activate/deactivate coverage.
 */
test('Operations manages geography and onboards a merchant', async ({ page }) => {
  test.setTimeout(120_000); // long journey: country, region, market, city, areas, merchant
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  const code = `e2e-${randomInt(0, 1e9)}`;

  await test.step('Operations signs in and opens Geography', async () => {
    await signIn(page, ops.email, ops.password);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    // Next time step: enrolment in the previous test used the current one (replay protection).
    await page
      .getByLabel('6-digit code')
      .fill(ops.totp.generate({ timestamp: Date.now() + 30_000 }));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'OPS_ADMIN');
    await openPage(page, 'Geography');
    await expect(page.getByRole('heading', { name: 'Geography' })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create city' })).toBeEnabled();
  });

  await test.step('adds a region to Yemen; country activation is not offered (D-004)', async () => {
    const yemen = page.getByTestId('country-YE');
    await expect(yemen).toContainText('+967');
    // Yemen is prepared active by the setup; only a super administrator can switch a country.
    await expect(yemen.getByTestId('country-status')).toHaveAttribute('data-status', 'ACTIVE');
    await expect(yemen.getByRole('button', { name: /^(Activate|Deactivate)$/ })).toHaveCount(0);
    await yemen.getByRole('button', { name: 'Regions' }).click();
    const panel = page.getByTestId('regions-YE');
    await panel.getByLabel('Region code').fill(code);
    await panel.getByLabel('Region name (English)').fill('Aden');
    await panel.getByLabel('Region name (Arabic)').fill('عدن');
    await panel.getByRole('button', { name: 'Add region' }).click();
    await expect(panel.getByRole('status')).toHaveText(`Region ${code} created (inactive).`);
    const region = panel.getByTestId(`region-${code}`);
    await region.getByRole('button', { name: 'Activate' }).click();
    await expect(region.getByTestId('region-status')).toHaveAttribute('data-status', 'ACTIVE');
    await yemen.getByRole('button', { name: 'Hide regions' }).click();
  });

  await test.step('creates a market (D-004) for the city', async () => {
    await page.getByLabel('Market code').fill(`${code}-yer`);
    await page.getByLabel('Market name').fill('Aden (E2E)');
    await page.getByLabel('Currency', { exact: true }).selectOption('YER');
    await page.getByLabel('Country', { exact: true }).selectOption('YE');
    await page.getByRole('button', { name: 'Create market' }).click();
    await expect(page.getByRole('status')).toHaveText(`Market ${code}-yer created (inactive).`);
    const market = page.getByTestId(`market-${code}-yer`);
    await expect(market).toContainText('100 minor units');
    // Commercial activation is a super administrator's (D-004, session 28): Operations prepare
    // the market and onboard merchants while it stays inactive.
    await expect(market.getByTestId('market-status')).toHaveAttribute('data-status', 'INACTIVE');
    const languages = market.getByRole('combobox', { name: `App languages of ${code}-yer` });
    await expect(languages).toHaveValue('ar,en');
    await languages.selectOption('en,ar');
    await expect(languages).toHaveValue('en,ar');
    await expect(market.getByRole('button', { name: 'Activate' })).toHaveCount(0);
  });

  await test.step('creates a city in the time zone of its country; a duplicate code is explained', async () => {
    await page.getByLabel('Market', { exact: true }).selectOption({ label: `${code}-yer (YER)` });
    await page.getByLabel('Region', { exact: true }).selectOption({ label: `Aden (${code})` });
    await page.getByLabel('City code').fill(code);
    await page.getByLabel('English name').fill('Aden');
    await page.getByLabel('Arabic name').fill('عدن');
    // Yemen has one time zone, so it is filled in.
    await expect(page.getByLabel('Time zone')).toHaveValue('Asia/Aden');
    await page.getByRole('button', { name: 'Create city' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'City ' })).toHaveText(
      `City ${code} created (inactive).`,
    );
    const row = page.getByTestId(`city-${code}`);
    await expect(row.getByTestId('city-status')).toHaveAttribute('data-status', 'INACTIVE');

    await page.getByLabel('Market', { exact: true }).selectOption({ label: `${code}-yer (YER)` });
    await page.getByLabel('Region', { exact: true }).selectOption({ label: `Aden (${code})` });
    await page.getByLabel('City code').fill(code);
    await page.getByLabel('English name').fill('Duplicate');
    await page.getByLabel('Arabic name').fill('مكرر');
    await page.getByRole('button', { name: 'Create city' }).click();
    await expect(page.getByRole('alert')).toHaveText('A city with this code already exists.');

    await row.getByRole('button', { name: 'Activate' }).click();
    await expect(row.getByTestId('city-status')).toHaveAttribute('data-status', 'ACTIVE');
    await row.getByRole('link', { name: code }).click();
    await expect(page.getByRole('heading', { level: 1 })).toContainText('Aden');
  });

  const boundary = page.getByLabel('Boundary (GeoJSON)');
  const createArea = page.getByRole('button', { name: 'Create area' });

  await test.step('invalid JSON and a self-crossing polygon are refused', async () => {
    await page.getByLabel('Area name').fill('Crater');
    await boundary.fill('{ not json');
    await expect(page.getByTestId('boundary-parse-error')).toHaveText('This is not valid JSON.');
    await expect(createArea).toBeDisabled();

    const bowtie = {
      type: 'Polygon',
      coordinates: [
        [
          [45.0, 12.75],
          [45.05, 12.8],
          [45.05, 12.75],
          [45.0, 12.8],
          [45.0, 12.75],
        ],
      ],
    };
    await boundary.fill(JSON.stringify(bowtie));
    await expect(page.getByTestId('boundary-preview')).toBeVisible();
    await createArea.click();
    await expect(page.getByRole('alert')).toContainText('The boundary is not a valid shape.');
    await expect(page.getByRole('alert')).toContainText(/Self-intersection/i);
  });

  await test.step('a geojson.io FeatureCollection creates an active area', async () => {
    const square = {
      type: 'FeatureCollection',
      features: [
        {
          type: 'Feature',
          properties: {},
          geometry: {
            type: 'Polygon',
            coordinates: [
              [
                [45.0, 12.75],
                [45.05, 12.75],
                [45.05, 12.8],
                [45.0, 12.8],
                [45.0, 12.75],
              ],
            ],
          },
        },
      ],
    };
    await boundary.fill(JSON.stringify(square));
    await page.getByLabel('Activate now').check();
    await createArea.click();
    await expect(page.getByRole('status')).toHaveText('Service area Crater created.');

    const area = page.getByTestId('area-Crater');
    await expect(area.getByTestId('area-status')).toHaveAttribute('data-status', 'ACTIVE');
    // 0.05° × 0.05° at ~12.8°N ≈ 5.4 km × 5.5 km ≈ 30 km².
    await expect(area).toContainText(/Area: (29|30|31)\.\d+ km²/);
    await expect(area.getByTestId('boundary-preview')).toBeVisible();

    // Its name can be corrected, and put back (T-GEO-014).
    for (const [from, to] of [
      ['Crater', 'Kraytar'],
      ['Kraytar', 'Crater'],
    ] as const) {
      const row = page.getByTestId(`area-${from}`);
      await row.getByRole('button', { name: 'Rename' }).click();
      await row.getByLabel('Name', { exact: true }).fill(to);
      await row.getByTestId('rename-form').getByRole('button', { name: 'Save' }).click();
      await expect(page.getByTestId(`area-${to}`)).toBeVisible({ timeout: 30_000 });
      await expect(page.getByTestId('rename-form')).toHaveCount(0);
    }

    await area.getByRole('button', { name: 'Deactivate' }).click();
    await expect(area.getByTestId('area-status')).toHaveAttribute('data-status', 'INACTIVE');
  });

  await test.step('replaces the boundary with a detailed 5,000-point outline', async () => {
    const area = page.getByTestId('area-Crater');
    await area.getByRole('button', { name: 'Replace boundary' }).click();
    // ~190 kB of JSON: above the API's global 100 kB limit, within the geo routes' 512 kB.
    const n = 5_000;
    const circle = Array.from({ length: n }, (_, i) => {
      const a = (2 * Math.PI * i) / n;
      return [45.025 + 0.05 * Math.cos(a) + 1e-13, 12.775 + 0.05 * Math.sin(a) + 1e-13];
    });
    circle.push(circle[0]!);
    await area
      .getByLabel('Boundary (GeoJSON)')
      .fill(JSON.stringify({ type: 'Polygon', coordinates: [circle] }));
    await area.getByRole('button', { name: 'Save boundary' }).click();
    // Radius 0.05° at ~12.8°N: π × 5.53 km × 5.42 km ≈ 94 km².
    await expect(area).toContainText(/Area: 9[0-9]\.\d+ km²/);
    await expect(area.getByLabel('Boundary (GeoJSON)')).toHaveCount(0); // edit form closed
  });

  // D-022: Operations onboards a merchant in the same market.
  const ownerEmail = `owner-${randomInt(0, 1e9)}@example.test`;
  let invitationToken = '';
  let owner = { headers: { Authorization: '' }, storeId: '' };

  await test.step('switches restaurants on: a new market offers no store type', async () => {
    await openPage(page, 'Store types');
    const card = page.getByTestId('store-type-RESTAURANT');
    await card.getByRole('button', { name: /^Markets/ }).click();
    const box = card.getByTestId(`type-market-${code}-yer`).getByRole('checkbox');
    await box.click();
    await expect(box).toBeChecked();
  });

  await test.step('creates and approves a merchant, adds a branch, invites the owner', async () => {
    await page.getByRole('link', { name: 'Merchants' }).click();
    await expect(page.getByRole('heading', { name: 'Merchants', level: 1 })).toBeVisible();
    await expect(page.getByRole('button', { name: 'Create merchant' })).toBeVisible();
    await page.getByLabel('Merchant name').fill(`Crater Kitchen ${code}`);
    await page.getByLabel('Market', { exact: true }).selectOption({ label: `${code}-yer (YER)` });
    await page.getByRole('button', { name: 'Create merchant' }).click();
    await page.getByRole('status').getByRole('link', { name: 'Open' }).click();
    await expect(page.getByTestId('merchant-status')).toHaveAttribute(
      'data-status',
      'PENDING_REVIEW',
    );

    await page.getByLabel('Reason (recorded in the audit log)').fill('Documents verified');
    await page.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByTestId('merchant-status')).toHaveAttribute('data-status', 'ACTIVE');

    await page.getByLabel('Branch name').fill('Crater');
    await page.getByLabel('City', { exact: true }).selectOption({ label: `Aden (${code})` });
    await page.getByLabel('Address and landmark').fill('Queen Arwa Street, near the post office');
    await page.getByLabel('Latitude').fill('12.7797');
    await page.getByLabel('Longitude').fill('45.0367');
    await page.getByRole('button', { name: 'Create branch' }).click();
    const branch = page.getByTestId('branch-Crater');
    await expect(branch.getByTestId('branch-status')).toHaveAttribute('data-status', 'PAUSED');
    await expect(branch).toContainText('Branch not active');

    // Coverage is explicit (T-GEO-008): a new branch serves nobody until Operations choose.
    await branch.getByRole('button', { name: 'Delivery coverage' }).click();
    const coverage = page.getByTestId('coverage');
    await expect(coverage.getByRole('alert')).toContainText('serves no area yet');
    await coverage.getByLabel('The whole city, except the areas ticked below').check();
    await coverage.getByLabel('Reason for the change').fill('E2E: serves all of Aden');
    await coverage.getByRole('button', { name: 'Save coverage' }).click();
    await expect(coverage.getByRole('status')).toHaveText('Coverage saved.');
    await expect(coverage.getByRole('alert')).toHaveCount(0);
    await coverage.getByRole('button', { name: 'Close' }).click();

    await page.getByLabel('Member email').fill(ownerEmail);
    await page.getByRole('button', { name: 'Create invitation' }).click();
    invitationToken = ((await page.getByTestId('invitation-token').textContent()) ?? '').trim();
    expect(invitationToken.length).toBeGreaterThan(30);
    await expect(page.getByTestId('pending-invitations')).toContainText(ownerEmail);
  });

  await test.step('uploads and accepts a verification document (T-MERCHANT-006)', async () => {
    await page.getByLabel('Upload a document').setInputFiles({
      name: 'registration.pdf',
      mimeType: 'application/pdf',
      buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
    });
    const documents = page.getByTestId('documents');
    const status = documents.getByTestId('document-status');
    await expect(status).toHaveAttribute('data-status', 'SUBMITTED');
    await page.getByLabel('Reason (shown to the owners)').fill('Matches the registry');
    await documents.getByRole('button', { name: 'Accept: registration.pdf' }).click();
    await expect(status).toHaveAttribute('data-status', 'ACCEPTED');
    await expect(documents).toContainText('Matches the registry');
  });

  await test.step('the owner accepts the invitation and appears as a member', async () => {
    const api = await request.newContext({ baseURL: API_URL });
    const accepted = await api.post('/api/v1/merchant-invitations/accept', {
      data: {
        token: invitationToken,
        password: 'cedar e2e passphrase',
        displayName: 'Crater Owner',
      },
    });
    expect(accepted.status()).toBe(200);
    const login = await api.post('/api/v1/auth/login', {
      data: {
        identifier: ownerEmail,
        password: 'cedar e2e passphrase',
        clientType: 'MERCHANT_WEB',
      },
    });
    expect(login.status()).toBe(200);
    await api.dispose();
    await page.reload();
    await expect(page.getByTestId('members')).toContainText(`${ownerEmail} · Owner`);
  });

  await test.step('reviews the products before the branch opens, and marks one (D-069)', async () => {
    // The owner adds a product through the real API (owners need a second factor, D-061a).
    const api = await request.newContext({ baseURL: API_URL });
    const login = await api.post('/api/v1/auth/login', {
      data: {
        identifier: ownerEmail,
        password: 'cedar e2e passphrase',
        clientType: 'MERCHANT_WEB',
      },
    });
    const session = (await login.json()) as { data: { accessToken: string } };
    const headers = { Authorization: `Bearer ${session.data.accessToken}` };
    const call = async (path: string, data: object = {}) => {
      const res = await api.post(`/api/v1${path}`, { headers, data });
      expect(res.ok(), path).toBe(true);
      return ((await res.json()) as { data: { id: string; secret: string } }).data;
    };
    const { secret } = await call('/me/mfa/totp/enroll');
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await call('/me/mfa/totp/activate', { code: totp.generate() });
    const mine = await api.get('/api/v1/merchant/memberships', { headers });
    const memberships = (await mine.json()) as { data: { stores: { id: string }[] }[] };
    const storeId = memberships.data[0]!.stores[0]!.id;
    owner = { headers, storeId };
    const category = await call(`/merchant/stores/${storeId}/categories`, { name: 'Cabinet' });
    await call(`/merchant/stores/${storeId}/products`, {
      categoryId: category.id,
      name: 'Syrup',
      priceMinor: '1000',
    });
    await api.dispose();

    const branch = page.getByTestId('branch-Crater');
    await expect(branch.getByTestId('branch-status')).toHaveAttribute('data-status', 'PAUSED');
    await branch.getByRole('button', { name: 'Products' }).click();
    const products = page.getByTestId('store-products');
    const syrup = products.getByTestId('admin-product-Syrup');
    await expect(syrup).toContainText('Cabinet');
    await syrup.getByRole('button', { name: 'Mark: Syrup' }).click();
    // Keyboard only: the reason field has the focus, Enter confirms.
    await page.keyboard.type('Licence review: prescription medicine');
    await page.keyboard.press('Enter');
    await expect(syrup).toContainText('Needs a prescription');
    await products.getByLabel('Only marked').check();
    await expect(syrup).toBeVisible();
    await products.getByLabel('Search by name').fill('nothing like this');
    await page.keyboard.press('Enter');
    await expect(products).toContainText('No product matches.');
    await products.getByRole('button', { name: 'Close' }).click();
  });

  await test.step('takes down a branch logo that breaks the rules (T-MERCHANT-008)', async () => {
    // The owner sets the logo through the real API and storage.
    const api = await request.newContext({ baseURL: API_URL });
    const { headers, storeId } = owner;
    const image = Buffer.from(
      'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
      'base64',
    );
    const started = await api.post('/api/v1/files/uploads', {
      headers,
      data: { purpose: 'STORE_LOGO', contentType: 'image/png', sizeBytes: image.byteLength },
    });
    const ticket = (await started.json()) as { data: { fileId: string; uploadUrl: string } };
    const put = await api.put(ticket.data.uploadUrl, {
      data: image,
      headers: { 'Content-Type': 'image/png' },
    });
    expect(put.ok()).toBe(true);
    const fileId = ticket.data.fileId;
    expect((await api.post(`/api/v1/files/${fileId}/complete`, { headers, data: {} })).ok()).toBe(
      true,
    );
    const set = await api.patch(`/api/v1/merchant/stores/${storeId}`, {
      headers,
      data: { logoFileId: fileId },
    });
    expect(set.ok()).toBe(true);

    await page.reload();
    const branch = page.getByTestId('branch-Crater');
    const logo = branch.getByTestId('store-picture-logo');
    await expect(logo.getByRole('img', { name: 'Logo' })).toBeVisible();
    await logo.getByRole('button', { name: 'Remove: Logo' }).click();
    const confirm = logo.getByRole('button', { name: 'Delete the picture' });
    await expect(confirm).toBeDisabled(); // a reason is required
    await logo.getByLabel('Reason for removing the picture').fill('Shows a phone number');
    await confirm.click();
    await expect(branch.getByTestId('store-picture-logo')).toHaveCount(0);
    await page.reload();
    await expect(branch.getByTestId('branch-status')).toBeVisible();
    await expect(branch.getByTestId('store-picture-logo')).toHaveCount(0);
    const after = await api.get(`/api/v1/merchant/stores/${storeId}`, { headers });
    expect(((await after.json()) as { data: { logoUrl: string | null } }).data.logoUrl).toBeNull();
    await api.dispose();
  });
});

/** T-MERCHANT-009: a customer adds a store through the API; Operations approves it here. */
test('Operations approves a store application', async ({ page }) => {
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  setSeedToken(
    await adminApiToken(ADMIN_EMAIL, ADMIN_PASSWORD, await nextCode(ADMIN_EMAIL, adminTotp!)),
  );
  // An active market and city that offer restaurants.
  const branch = await seedDeliveryBranch();
  const marketId = await withDb(async (db) => {
    const city = await db.query<{ market_id: string }>(
      'SELECT market_id FROM cities WHERE id = $1',
      [branch.cityId],
    );
    return city.rows[0]!.market_id;
  });
  const api = await request.newContext({ baseURL: API_URL });
  const registered = await api.post('/api/v1/auth/register', {
    data: {
      phone: await unusedPhone(),
      password: 'harbour e2e passphrase',
      displayName: 'Store Applicant',
    },
  });
  expect(registered.status()).toBe(201);
  const applicant = (await registered.json()).data as { userId: string; accessToken: string };
  // The code is identity's journey; here only a verified phone matters.
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [applicant.userId]),
  );
  const headers = { Authorization: `Bearer ${applicant.accessToken}` };
  const name = `Harbour Diner ${applicant.userId.slice(-8)}`;
  const sent = await api.post('/api/v1/me/merchant-application', {
    headers: { ...headers, 'Idempotency-Key': `e2e-application-${applicant.userId}` },
    data: {
      marketId,
      cityId: branch.cityId,
      storeType: 'RESTAURANT',
      name,
      addressText: 'Crater, harbour road',
      location: { lat: 12.7797, lng: 45.0367 },
    },
  });
  expect(sent.status()).toBe(201);

  await signIn(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'OPS_ADMIN');
  await page.getByRole('link', { name: 'Applications' }).click();
  await page.getByRole('link', { name }).click();
  const state = page.getByTestId('application-status');
  await expect(state).toHaveAttribute('data-status', 'PENDING_REVIEW');
  await expect(page.getByText('Crater, harbour road')).toBeVisible();
  const approve = page.getByRole('button', { name: 'Approve', exact: true });
  await expect(approve).toBeDisabled();
  await page.getByLabel('Reason (recorded in the audit log)').fill('Visited the shop');
  await approve.click();
  await expect(state).toHaveAttribute('data-status', 'APPROVED');
  const mine = await api.get('/api/v1/me/merchant-application', { headers });
  expect(((await mine.json()) as { data: { state: string } }).data.state).toBe('APPROVED');
  await api.dispose();
});

/**
 * T-WEB-013: Operations approves a courier, assigns a delivery nobody accepted (D-008), and
 * resolves a failed delivery once the branch confirms the goods are back (D-009). The customer,
 * branch and courier act through the real API; Operations works only in the browser.
 */
test('Operations approves couriers, assigns stuck deliveries and resolves failed ones', async ({
  page,
}) => {
  test.setTimeout(150_000);
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  setSeedToken(
    await adminApiToken(ADMIN_EMAIL, ADMIN_PASSWORD, await nextCode(ADMIN_EMAIL, adminTotp!)),
  );
  const branch = await seedDeliveryBranch();
  deliveryMarket = {
    label: branch.marketLabel,
    code: /\((dl-\d+), YER\)/.exec(branch.marketLabel)![1]!,
  };
  const applicant = await courierApplicant(branch.cityId);
  const row = page.getByTestId(`courier-${applicant.userId}`);

  await test.step('Operations signs in and sees the application', async () => {
    await signIn(page, ops.email, ops.password);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', 'OPS_ADMIN');
    await page.getByRole('link', { name: 'Couriers' }).click();
    await expect(row).toContainText(applicant.displayName);
    await expect(row).toContainText('Aden');
    await expect(row.getByTestId('courier-status')).toHaveAttribute('data-status', 'APPLIED');
  });

  await test.step('Operations overrides the search radii for the market; the cash limit stays read-only', async () => {
    await openPage(page, 'Policies');
    await page.getByRole('tab', { name: 'Market' }).click();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
    const radii = page.getByTestId('policy-dispatch.radii');
    await expect(radii.getByTestId('policy-effective')).toContainText('3,000 → 5,000 → 8,000 m');
    await expect(radii.getByTestId('policy-source')).toContainText(
      'Inherited from the platform default',
    );
    await radii.getByRole('button', { name: 'Override here' }).click();
    await radii.getByLabel('Radii, smallest first (m)').fill('2000, 4000, 6000');
    await radii.getByLabel('Reason for the change (kept in the history)').fill('Dense city centre');
    await radii.getByRole('button', { name: 'Save' }).click();
    await expect(radii.getByTestId('policy-effective')).toContainText('2,000 → 4,000 → 6,000 m');
    await expect(radii.getByTestId('policy-source')).toContainText(
      'Set at this market (revision 1)',
    );
    await radii.getByRole('button', { name: 'History' }).click();
    await expect(radii.getByTestId('policy-revision-1')).toContainText('2,000 → 4,000 → 6,000 m');
    await expect(radii.getByTestId('policy-previous-1')).toHaveText('Not set');
    await expect(radii.getByTestId('revision-author')).toHaveText('by Ops Person');

    // ADR-0028: default, inherited and own value side by side; the new scopes are offered.
    await radii.getByText('Compare default, inherited and own value').click();
    await expect(radii.getByTestId('policy-layer-default')).toContainText(
      '3,000 → 5,000 → 8,000 m',
    );
    await expect(radii.getByTestId('policy-layer-override')).toContainText(
      '2,000 → 4,000 → 6,000 m',
    );
    for (const name of ['Country', 'Region', 'Merchant', 'Delivery area']) {
      await expect(page.getByRole('tab', { name, exact: true })).toBeVisible();
    }

    // Invalid values are explained, and nothing is saved.
    const timing = page.getByTestId('policy-dispatch.timing');
    await timing.getByRole('button', { name: 'Override here' }).click();
    await timing.getByLabel('Offer expires after (s)').fill('5');
    await timing.getByLabel('Reason for the change (kept in the history)').fill('Too short');
    await timing.getByRole('button', { name: 'Save' }).click();
    await expect(timing.getByRole('alert')).toContainText('outside the allowed range');

    const cash = page.getByTestId('policy-courier.cash_limit');
    await expect(cash.getByTestId('policy-effective')).toContainText('1,000,000.00 YER');
    await expect(cash).toContainText('Read only (Finance can change it).');
    await expect(cash.getByRole('button', { name: /Override here|Change/ })).toHaveCount(0);

    // Courier pay (T-DELIVERY-010): Operations sees it, Finance changes it.
    await openPage(page, 'Courier pay');
    await expect(page.getByRole('heading', { name: 'Courier pay', level: 1 })).toBeVisible();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
    const rules = page.getByTestId('pay-rules');
    await expect(rules).toContainText('Whole market: Aden (delivery e2e)');
    await expect(rules).toContainText('600.00 YER');
    await expect(rules.locator('[data-status="CURRENT"]')).toHaveCount(1);
    await expect(page.getByTestId('pay-read-only')).toBeVisible();
    await expect(page.getByRole('button', { name: 'End now' })).toHaveCount(0);
    await page.getByRole('link', { name: 'Couriers' }).click();
  });

  await test.step('approving needs a reason; the courier then appears as approved', async () => {
    await expect(row.getByRole('button', { name: 'Approve' })).toBeDisabled();
    await row.getByLabel('Reason (recorded in the audit log)').fill('Licence and ID checked');
    await row.getByRole('button', { name: 'Approve' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('tab', { name: 'Approved' }).click();
    await expect(row.getByTestId('courier-status')).toHaveAttribute('data-status', 'APPROVED');
    await expect(row.getByTestId('courier-availability')).toHaveText('Offline');
  });

  // Nobody is online when the branch accepts, so the automatic search finds no courier.
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  const courierToken = await courierOnline(applicant);
  const ref = await orderRefOf(orderId);

  await test.step('the stuck delivery is assigned by hand to an online courier', async () => {
    await page.getByRole('link', { name: 'Deliveries' }).click();
    const stuck = page.getByTestId(`escalated-${orderId}`);
    await expect(stuck).toContainText(ref);
    await expect(stuck).toContainText(branch.storeName);
    await expect(stuck).toContainText('Searching for too long');
    await stuck.getByRole('button', { name: 'Assign a courier' }).click();
    const choice = stuck.getByRole('radio', { name: applicant.displayName });
    await expect(choice).toBeVisible();
    await expect(stuck).toContainText(/1\d\d m/); // about 110 m from the branch
    await choice.check();
    await stuck.getByLabel('Reason (recorded in the audit log)').fill('Nobody accepted');
    await stuck.getByRole('button', { name: 'Assign' }).click();
    await expect(page.getByRole('status')).toHaveText(
      `Order ${ref} assigned to ${applicant.displayName}.`,
    );
    await expect(stuck).toHaveCount(0);
  });

  // The courier collects the order and the customer refuses it at the door.
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  await courierStep(courierToken, deliveryId, 'arrived');
  await courierStep(courierToken, deliveryId, 'picked-up');
  await courierStep(courierToken, deliveryId, 'departed');
  await courierStep(courierToken, deliveryId, 'failed', {
    cause: 'CUSTOMER_REFUSED',
    note: 'Refused at the door',
  });
  const incident = page.getByTestId(`incident-${orderId}`);

  await test.step('the failed delivery waits for the branch before it can count as returned', async () => {
    await page.reload();
    await expect(incident).toContainText('Customer refused the order');
    await expect(incident).toContainText('Refused at the door');
    await expect(incident.getByTestId('branch-confirmation')).toContainText(
      'has not confirmed a return',
    );
    await expect(incident.getByRole('option', { name: /Returned to the store/ })).toBeDisabled();
    // Courier holding goods of an open incident cannot be suspended.
    await page.getByRole('link', { name: 'Couriers' }).click();
    await page.getByRole('tab', { name: 'Approved' }).click();
    await row.getByLabel('Reason (recorded in the audit log)').fill('Complaint review');
    await row.getByRole('button', { name: 'Suspend' }).click();
    await expect(row.getByRole('alert')).toHaveText(
      'The courier is holding a delivery (or the goods of a failed one). Resolve that first.',
    );
  });

  await test.step('after the branch confirms, Operations resolves it as returned', async () => {
    await seedApi(
      'POST',
      `/merchant/orders/${orderId}/confirm-return`,
      undefined,
      branch.ownerToken,
    );
    await page.getByRole('link', { name: 'Deliveries' }).click();
    await expect(incident.getByTestId('branch-confirmation')).toContainText(
      'The branch confirmed the goods are back',
    );
    await incident.getByLabel('Outcome').selectOption('RETURNED_TO_STORE');
    await incident.getByLabel('Responsible party').selectOption('CUSTOMER');
    await incident
      .getByLabel('Resolution note (recorded in the audit log)')
      .fill('Customer refused a correct order');
    await incident.getByRole('button', { name: 'Resolve' }).click();
    await expect(incident).toHaveCount(0);
    await page.getByRole('tab', { name: 'Resolved' }).click();
    await expect(incident.getByTestId('incident-resolution')).toContainText(
      'Returned to the store · responsible: Customer',
    );
  });

  await test.step('with the goods settled, the courier can be suspended', async () => {
    await page.getByRole('link', { name: 'Couriers' }).click();
    await page.getByRole('tab', { name: 'Approved' }).click();
    await row.getByLabel('Reason (recorded in the audit log)').fill('Complaint review');
    await row.getByRole('button', { name: 'Suspend' }).click();
    await expect(row).toHaveCount(0);
    await page.getByRole('tab', { name: 'Suspended' }).click();
    await expect(row.getByTestId('courier-status')).toHaveAttribute('data-status', 'SUSPENDED');
  });
});

test('the console is Arabic and right to left by default; English is one click away', async ({
  browser,
}) => {
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  // A browser without the language cookie (the config's English cookie would apply otherwise).
  const page = await browser.newPage({ storageState: { cookies: [], origins: [] } });

  await test.step('the login page is Arabic, right to left, with Arabic errors', async () => {
    await page.goto('/login');
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'إدارة المنصة' })).toBeVisible();
    // The console's name comes from the platform branding (T-BRAND-002).
    await expect(page).toHaveTitle('إدارة وصّل');
    await expect(page.getByTestId('brand-mark')).toContainText('إدارة وصّل');
    await expect(page.getByRole('button', { name: 'تسجيل الدخول' })).toBeEnabled();
    await page.getByLabel('البريد الإلكتروني').fill(ADMIN_EMAIL);
    await page.getByLabel('كلمة المرور').fill('not the right password');
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page.getByRole('alert')).toHaveText('البريد الإلكتروني أو كلمة المرور غير صحيحة.');
  });

  await test.step('signed in, the overview and the policies are Arabic', async () => {
    await page.getByLabel('كلمة المرور').fill(ADMIN_PASSWORD);
    await page.getByRole('button', { name: 'تسجيل الدخول' }).click();
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('الرمز المكوّن من 6 أرقام').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await page.getByRole('button', { name: 'تحقق' }).click();
    await expect(page.getByTestId('roles')).toHaveText('مدير عام');
    await openPage(page, 'السياسات');
    const radii = page.getByTestId('policy-dispatch.radii');
    await expect(radii.getByRole('heading', { name: 'نطاقات البحث عن مندوب' })).toBeVisible();
    await expect(radii.getByTestId('policy-source')).toContainText(
      'مضبوط على مستوى المنصة (الافتراضي)',
    );
    // The list and its unit read right to left, so the arrows turn too.
    await expect(radii.getByTestId('policy-effective')).toContainText('3,000 ← 5,000 ← 8,000 م');
  });

  await test.step('switching to English keeps the page; switching back restores Arabic', async () => {
    const here = page.url();
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('dir', 'ltr');
    await expect(page.getByRole('heading', { name: 'Policies', level: 1 })).toBeVisible();
    expect(page.url()).toBe(here);
    await expect(page).toHaveTitle('Policies · Wassel Admin');
    await expect(page.getByTestId('brand-mark')).toContainText('Wassel Admin');
    await page.getByTestId('language-switch').click();
    await expect(page.locator('html')).toHaveAttribute('lang', 'ar');
  });

  await page.close();
});

test('Finance sets courier pay for a delivery zone, then ends it', async ({ page }) => {
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  expect(deliveryMarket, 'runs after the courier journey seeded a market').toBeDefined();
  const market = deliveryMarket!;

  await test.step('the super administrator opens Courier pay for the delivery market', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await page.getByRole('button', { name: 'Verify' }).click();
    await openPage(page, 'Courier pay');
    await expect(page.getByRole('heading', { name: 'Courier pay', level: 1 })).toBeVisible();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: market.label });
    await expect(page.getByTestId('pay-rules')).toContainText('development value');
  });

  await test.step('an amount is required; a zone gets base pay plus pay per km', async () => {
    await page.getByLabel('Applies to').selectOption({ label: `Crater ${market.code} · Aden` });
    await page.getByLabel('Method').selectOption('BASE_PLUS_DISTANCE');
    await page.getByRole('button', { name: 'Save as new version' }).click();
    await expect(page.getByRole('alert')).toHaveText('Enter a valid amount (zero or more).');
    await page.getByLabel('Base pay (YER)').fill('400');
    await page.getByLabel('Per km (YER)').fill('100');
    await page.getByLabel('Note (optional)').fill('Crater pilot');
    await page.getByRole('button', { name: 'Save as new version' }).click();
    await expect(page.getByTestId('pay-added')).toHaveText(
      'Saved as version 1. It applies to offers made from now on.',
    );
    const zone = page.getByRole('row', { name: new RegExp(`Zone: Crater ${market.code}`) });
    await expect(zone).toContainText('400.00 YER + 100.00 YER per km');
    await expect(zone.locator('[data-status]')).toHaveAttribute('data-status', 'CURRENT');
  });

  await test.step('a stale session confirms identity before ending a rule (T-AUTH-018)', async () => {
    await withDb((db) =>
      db.query(
        `UPDATE user_sessions s SET recent_auth_at = now() - interval '1 day'
           FROM users u WHERE u.id = s.user_id AND u.email = $1`,
        [ADMIN_EMAIL],
      ),
    );
    const zone = page.getByRole('row', { name: new RegExp(`Zone: Crater ${market.code}`) });
    await zone.getByRole('button', { name: 'End now' }).click();
    const dialog = page.getByRole('dialog', { name: 'Confirm it is you' });
    await dialog.getByLabel('Authenticator code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await dialog.getByRole('button', { name: 'Confirm' }).click();
    await expect(dialog).toBeHidden();
    await expect(zone.locator('[data-status]')).toHaveAttribute('data-status', 'CURRENT');
  });

  await test.step('ending the zone rule leaves the market rule in force', async () => {
    const zone = page.getByRole('row', { name: new RegExp(`Zone: Crater ${market.code}`) });
    await zone.getByRole('button', { name: 'End now' }).click();
    await expect(zone.locator('[data-status]')).toHaveAttribute('data-status', 'ENDED');
    const whole = page.getByRole('row', { name: /Whole market/ });
    await expect(whole.locator('[data-status]')).toHaveAttribute('data-status', 'CURRENT');
  });
});

test('Finance schedules a policy change, then cancels it', async ({ page }) => {
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Policies');

  const card = page.getByTestId('policy-courier.cash_remittance');
  const before = await card.getByTestId('policy-effective').innerText();
  await card.getByRole('button', { name: /^(Override here|Change)$/ }).click();
  await card.getByLabel('Hand in within (h)').fill('48');
  await card.getByLabel('Takes effect on (leave empty to apply now)').fill('2099-01-01T08:00');
  await card.getByLabel('Reason for the change (kept in the history)').fill('New year rule');
  await card.getByRole('button', { name: 'Schedule change' }).click();

  const upcoming = card.getByTestId('policy-upcoming');
  await expect(upcoming).toContainText('48');
  await expect(upcoming).toContainText('2099');
  await expect(card.getByTestId('policy-effective')).toHaveText(before, { useInnerText: true });

  await upcoming.getByRole('button', { name: 'Cancel this change' }).click();
  await upcoming.getByLabel('Reason for cancelling').fill('Plan changed');
  await upcoming.getByRole('button', { name: 'Confirm cancellation' }).click();
  await expect(upcoming).toBeHidden();
  await card.getByRole('button', { name: 'History' }).click();
  await expect(card.getByTestId('policy-history')).toContainText('Cancellation');
  await expect(card.getByTestId('policy-history')).toContainText('Cancelled');
});

test('Finance sets an optional cash order limit, in Arabic and English', async ({ page }) => {
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Policies');
  await page.getByRole('tab', { name: 'Market' }).click();
  await page.locator('#policy-subject').selectOption({ index: 1 });

  const card = page.getByTestId('policy-customer.cash_value_limit');
  await card.getByRole('button', { name: /^(Override here|Change)$/ }).click();
  // The second amount stays empty: no limit for established customers.
  await card.getByLabel(/^New customers: largest cash order/).fill('10000');
  await card.getByLabel('Reason for the change (kept in the history)').fill('Cash limit trial');
  await card.getByRole('button', { name: 'Save' }).click();
  await expect(card.getByTestId('policy-effective')).toContainText('10,000');
  await expect(card.getByTestId('policy-effective')).toContainText('No limit');

  await page.getByTestId('language-switch').click();
  await expect(card).toContainText('أكبر طلب نقدي');
  await expect(card.getByTestId('policy-effective')).toContainText('بلا حد');

  // The test database is shared: leave no limit behind for other journeys or the next run.
  await page.getByTestId('language-switch').click();
  await card.getByRole('button', { name: 'Change', exact: true }).click();
  await card.getByLabel('Reason for the change (kept in the history)').fill('Trial over');
  await card.getByRole('button', { name: 'Remove override' }).click();
  await expect(card.getByTestId('policy-effective')).toHaveText('Not set');
});

test('Finance sees which commission applies to a branch and runs a promotion', async ({ page }) => {
  expect(deliveryMarket, 'runs after the courier journey seeded a market').toBeDefined();
  const market = deliveryMarket!;
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Commission');
  await page.getByLabel('Market', { exact: true }).selectOption({ label: market.label });

  const branch = page.getByLabel('Branch', { exact: true });
  const option = branch.locator('option', { hasText: `Grill ${market.code}` });
  await branch.selectOption((await option.getAttribute('value'))!);
  const effective = page.getByTestId('commission-effective');
  await expect(effective).toContainText('Whole market');

  await page.getByLabel('Applies to').selectOption({ label: 'Restaurant' });
  await page.getByLabel('Percent (0 to 100)').fill('7.5');
  const end = new Date(Date.now() + 2 * 86_400_000).toISOString().slice(0, 16);
  await page.getByLabel(/Promotion ends/).fill(end);
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await expect(page.getByTestId('commission-added')).toContainText('version 1');
  await expect(effective).toContainText('7.5% — Business category: Restaurant (promotion until');

  const row = page.getByRole('row', { name: /Business category: Restaurant/ });
  await row.getByRole('button', { name: 'End now' }).click();
  await expect(row.locator('[data-status]')).toHaveAttribute('data-status', 'ENDED');
  await expect(effective).toContainText('Whole market');
});

test('Finance sets a delivery fee from one zone to another, then ends it', async ({ page }) => {
  expect(deliveryMarket, 'runs after the courier journey seeded a market').toBeDefined();
  const market = deliveryMarket!;
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Delivery fees');
  await page.getByLabel('Market', { exact: true }).selectOption({ label: market.label });

  const zone = `Crater ${market.code} (Aden)`;
  await page.getByLabel('Applies to').selectOption({ label: zone });
  await page.getByLabel('Only from branches in this zone').selectOption({ label: zone });
  await page.getByLabel('Fee (YER)').fill('750');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await expect(page.getByTestId('fee-added')).toContainText('version 1');

  const row = page.getByRole('row', { name: /From Crater/ });
  await expect(row).toContainText('750.00 YER');
  await row.getByRole('button', { name: 'End now' }).click();
  await expect(row.locator('[data-status]')).toHaveAttribute('data-status', 'ENDED');
});

test('Finance sets waiting and return-trip rates for couriers, then ends one', async ({ page }) => {
  expect(deliveryMarket, 'runs after the courier journey seeded a market').toBeDefined();
  const market = deliveryMarket!;
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Pay additions' }).click();
  await page.getByLabel('Market', { exact: true }).selectOption({ label: market.label });
  await expect(
    page.getByText('No rates for this market yet, so nothing extra is paid.'),
  ).toBeVisible();

  await page.getByLabel('Applies to').selectOption({ index: 1 }); // the whole market
  await page.locator('#addition-kind').selectOption('WAITING_TIME');
  await page.getByLabel('Per minute (YER)').fill('10');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await expect(page.getByRole('alert')).toHaveText(
    'Enter the grace period as whole minutes (0 or more).',
  );
  await page.getByLabel('Grace period (minutes, not paid)').fill('10');
  await page.getByLabel('Most per delivery (YER, optional)').fill('200');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  await expect(page.getByTestId('addition-rate-added')).toContainText('version 1');
  const waiting = page.getByRole('row', { name: /Waiting at the branch/ });
  await expect(waiting).toContainText('10.00 YER per minute after 10 min, at most 200.00 YER');

  await page.locator('#addition-kind').selectOption('RETURN_TRIP');
  await page.getByLabel('Amount paid once (YER)').fill('25');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  const back = page.getByRole('row', { name: /Return trip to the branch/ });
  await expect(back).toContainText('25.00 YER');
  await back.getByRole('button', { name: 'End now' }).click();
  await expect(back.locator('[data-status]')).toHaveAttribute('data-status', 'ENDED');
  await expect(waiting.locator('[data-status]')).toHaveAttribute('data-status', 'CURRENT');
});

test("Finance closes a courier's cash short; a second person approves the write-off", async ({
  page,
}) => {
  test.setTimeout(150_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);

  // A courier delivers one cash order and keeps all of it (seeded through the real API).
  const branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  await seedApi(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'Licence checked' },
    admin,
  );
  const courierToken = await courierOnline(applicant);
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await seedApi(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: applicant.userId, reason: 'E2E assignment' },
    admin,
  );
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courierToken, deliveryId, step);
  }
  const due = await withDb(async (db) => {
    const r = await db.query<{ payable: string }>(
      'SELECT payable_minor::text AS payable FROM orders WHERE id = $1',
      [orderId],
    );
    return BigInt(r.rows[0]!.payable);
  });
  await seedApi(
    'POST',
    `/courier/deliveries/${deliveryId}/delivered`,
    { collectedMinor: due.toString() },
    courierToken,
    { 'Idempotency-Key': `e2e-${randomInt(0, 1e9)}` },
  );
  // The customer says they paid more than the courier recorded; it moves no money.
  await answerCashWrong(orderId, due, due + 10000n);
  // The Operations person is also given Finance, to be the second pair of eyes.
  const opsId = await withDb(async (db) => {
    const r = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [ops.email]);
    return r.rows[0]!.id;
  });
  await seedApi('POST', `/admin/users/${opsId}/roles`, { role: 'FINANCE' }, admin);
  const handedFirst = 5000n; // 50.00 YER handed in by order, before the close
  const counted = due - handedFirst - 10000n; // 100.00 YER short
  const fmt = (minor: bigint) =>
    `${(minor / 100n).toLocaleString('en-US')}.${(minor % 100n).toString().padStart(2, '0')} YER`;

  await test.step('the super administrator closes the cash: the missing part is a shortage', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.getByRole('link', { name: 'Courier cash' }).click();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
    await page
      .getByTestId('courier-cash-list')
      .getByRole('link', { name: applicant.displayName })
      .click();
    await expect(page.getByTestId('cash-held')).toContainText(fmt(due));
    await expect(page.getByTestId('cash-books')).toContainText(fmt(due));

    // Hand in part of the one order: tick it, enter what was brought, and open the receipt.
    const handIn = page.getByTestId('hand-in');
    await handIn.getByLabel('Select all').check();
    await expect(handIn.getByTestId('hand-in-total')).toContainText(fmt(due));
    await handIn.getByLabel('Brought less than the total (YER, optional)').fill('50.00');
    await handIn.getByRole('button', { name: 'Record hand-in' }).click();
    await handIn.getByRole('link', { name: 'Open the receipt' }).click();
    const receipt = page.getByTestId('cash-receipt');
    await expect(receipt).toContainText(/CR-\d{6}/);
    await expect(receipt.getByTestId('receipt-total')).toContainText('50.00 YER');
    await expect(receipt.getByTestId('receipt-answer')).toContainText('Waiting for');
    await page.getByRole('link', { name: "Back to the courier's cash" }).click();
    await expect(page.getByTestId('cash-held')).toContainText(fmt(due - handedFirst));

    // The courier disputes the amount (through the real API, as their app does).
    const handInId = await withDb(async (db) => {
      const r = await db.query<{ id: string }>(
        'SELECT id FROM courier_cash_handovers WHERE courier_id = $1',
        [applicant.userId],
      );
      return r.rows[0]!.id;
    });
    await seedApi(
      'POST',
      `/courier/cash/hand-ins/${handInId}/answer`,
      { answer: 'DISPUTED', claimedMinor: '6000', note: 'I gave sixty' },
      courierToken,
      { 'Idempotency-Key': `e2e-${randomInt(0, 1e9)}` },
    );
    const form = page.getByTestId('close-cash');
    await form.getByLabel('Counted (YER)').fill((Number(counted) / 100).toFixed(2));
    await expect(form.getByTestId('close-short')).toHaveText(
      '100.00 YER will be recorded as short.',
    );
    await form.getByRole('button', { name: 'Close cash' }).click();
    await expect(form.getByRole('alert')).toHaveText('Enter a reason (at least 3 characters).');
    await form.getByLabel('Reason (required when something is short)').fill('Courier lost a note');
    await form.getByRole('button', { name: 'Close cash' }).click();
    await expect(page.getByTestId('cash-held')).toContainText('0.00 YER');
    await expect(page.getByTestId('cash-open-shortage')).toContainText('100.00 YER');
    // T-WEB-015: the breakdown shows the limits and what is left before the limit.
    await expect(page.getByTestId('cash-market-limit')).toContainText('YER');
    await expect(page.getByTestId('cash-courier-limit')).toBeVisible();
    await expect(page.getByTestId('cash-remaining')).toContainText('YER');
  });

  await test.step('the reconciliation shows it; the proposer cannot approve their own proposal', async () => {
    await page.getByRole('link', { name: 'Cash reconciliation' }).click();
    await expect(
      page.getByRole('heading', { name: 'Cash reconciliation', level: 1 }),
    ).toBeVisible();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
    const row = page.getByTestId(`recon-${applicant.userId}`);
    await expect(row.getByTestId('recon-held')).toContainText('0.00 YER');
    await expect(row.getByTestId('recon-difference')).toContainText('0.00 YER');
    await expect(row.getByTestId('recon-open-shortage')).toContainText('100.00 YER');
    const review = page.getByTestId('cash-review');
    await expect(review).toContainText('Courier handed in less');
    await review.getByLabel('Choose a settlement…').selectOption('WRITE_OFF');
    await review.getByLabel('Reason (kept in the audit log)').fill('Small amount, first time');
    await review.getByRole('button', { name: 'Propose' }).click();
    await expect(review.locator('[data-status]')).toHaveAttribute('data-status', 'PROPOSED');
    await expect(review.getByTestId('waiting-other')).toBeVisible();
    await expect(review.getByRole('button', { name: 'Approve' })).toHaveCount(0);
    await page.getByRole('button', { name: 'Sign out' }).click();
    await expect(page).toHaveURL(/\/login$/);
  });

  await test.step('another Finance person approves; nothing is left to review', async () => {
    await signIn(page, ops.email, ops.password);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
    await page.getByRole('button', { name: 'Verify' }).click();
    await page.getByRole('link', { name: 'Cash reconciliation' }).click();
    await expect(
      page.getByRole('heading', { name: 'Cash reconciliation', level: 1 }),
    ).toBeVisible();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
    const attention = page.getByTestId('cash-attention');
    await expect(attention).toContainText('Disputed: the courier says 60.00 YER');
    await attention.getByLabel('What did you find?').fill('Counted the desk drawer again');
    await attention.getByRole('button', { name: 'Mark reviewed' }).click();
    await expect(attention).toContainText('Counted the desk drawer again');
    const review = page.getByTestId('cash-review');
    await expect(review.getByTestId('discrepancy-proposal')).toContainText('Write off');
    await review.getByRole('button', { name: 'Approve' }).click();
    await expect(page.getByText('Nothing to review.')).toBeVisible();
    const row = page.getByTestId(`recon-${applicant.userId}`);
    await expect(row.getByTestId('recon-open-shortage')).toContainText('0.00 YER');
  });

  await test.step("the customer's cash answer is marked reviewed with a note", async () => {
    const answers = page.getByTestId('cash-answers');
    await expect(answers.getByTestId('cash-answer-amount')).toContainText(fmt(due + 10000n));
    await answers.getByLabel('What was checked').fill('Called the customer and the courier');
    await answers.getByRole('button', { name: 'Mark reviewed' }).click();
    await expect(answers).toContainText('No cash answers to show.');
  });
});

test('one person proposes compensation for a failed delivery; another approves it', async ({
  page,
}) => {
  test.setTimeout(150_000);
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);

  // A delivery that failed on the way and was reviewed (seeded through the real API).
  const branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  await seedApi(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'Licence checked' },
    admin,
  );
  const courierToken = await courierOnline(applicant);
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await seedApi(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: applicant.userId, reason: 'E2E assignment' },
    admin,
  );
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courierToken, deliveryId, step);
  }
  await seedApi(
    'POST',
    `/courier/deliveries/${deliveryId}/failed`,
    { cause: 'INCORRECT_ADDRESS' },
    courierToken,
    { 'Idempotency-Key': `e2e-${randomInt(0, 1e9)}` },
  );
  const incidentId = await withDb(async (db) => {
    const r = await db.query<{ id: string }>(
      'SELECT id FROM delivery_incidents WHERE delivery_id = $1',
      [deliveryId],
    );
    return r.rows[0]!.id;
  });
  await seedApi(
    'POST',
    `/admin/delivery-incidents/${incidentId}/resolve`,
    { resolution: 'DISPOSED', responsibleParty: 'CUSTOMER', note: 'Wrong address given' },
    admin,
  );
  // The Operations person is also given Finance, to be the second pair of eyes.
  const opsId = await withDb(async (db) => {
    const r = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [ops.email]);
    return r.rows[0]!.id;
  });
  await seedApi('POST', `/admin/users/${opsId}/roles`, { role: 'FINANCE' }, admin);
  const proposal = page.getByTestId(`compensation-${orderId}`);

  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Compensation' }).click();
  await page.getByLabel('Reviewed incident').selectOption(incidentId);
  // Staff attach a photo of the incident and can open it again.
  const evidence = page.getByTestId(`evidence-${incidentId}`);
  await evidence.getByRole('button', { name: 'Show evidence' }).click();
  await expect(evidence).toContainText('No files attached.');
  await evidence.getByTestId('incident-evidence-input').setInputFiles({
    name: 'door.pdf',
    mimeType: 'application/pdf',
    buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
  });
  await expect(evidence).toContainText('door.pdf');
  await expect(evidence).toContainText('From staff');
  await page.getByLabel('Who is compensated').selectOption('MERCHANT');
  await page.getByLabel('Amount (YER)').fill('150');
  await page.getByLabel('Reason').fill('Food prepared for a refused order');
  await page.getByRole('button', { name: 'Send for review' }).click();
  await expect(proposal).toContainText('150.00 YER');
  await expect(proposal).toContainText('Waiting for another person to decide.');
  await expect(proposal.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  await signIn(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Compensation' }).click();
  await proposal.getByRole('button', { name: 'Approve' }).click();
  await expect(proposal.locator('[data-status]')).toHaveAttribute('data-status', 'APPROVED');
});

test('one person proposes a courier bonus; another approves it', async ({ page }) => {
  test.setTimeout(150_000);
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);

  // A delivery with an assigned courier (seeded through the real API).
  const branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  await seedApi(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'Licence checked' },
    admin,
  );
  await courierOnline(applicant);
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await seedApi(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: applicant.userId, reason: 'E2E assignment' },
    admin,
  );
  const row = page.getByTestId(`addition-BONUS-${orderId}`);

  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Pay additions' }).click();
  await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
  await choose(page, 'addition-courier', applicant.userId, applicant.displayName);
  await choose(page, 'addition-delivery', deliveryId);
  await page.getByLabel('Amount (YER)').fill('70');
  await page.getByLabel('Reason').fill('Delivered in heavy rain');
  await page.getByRole('button', { name: 'Send for review' }).click();
  await expect(page.getByTestId('addition-proposed')).toBeVisible();
  await expect(row).toContainText('70.00 YER');
  await expect(row).toContainText('Waiting for another person to decide.');
  await expect(row.getByRole('button', { name: 'Approve' })).toHaveCount(0);

  // A rate for this courier alone needs a reason and the second person.
  await page.locator('#addition-scope').selectOption('COURIER');
  await page.locator('#addition-kind').selectOption('RETURN_TRIP');
  await choose(page, 'rate-courier', applicant.userId, applicant.displayName);
  await page.getByLabel('Why this courier has a rate of their own').fill('Covers a far district');
  await page.getByLabel('Amount paid once (YER)').fill('90');
  await page.getByRole('button', { name: 'Save as new version' }).click();
  const courierRate = page.getByRole('row', { name: /Covers a far district/ });
  await expect(courierRate.locator('[data-status]')).toHaveAttribute('data-status', 'PROPOSED');
  await expect(courierRate.getByRole('button', { name: 'Approve' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Sign out' }).click();
  await expect(page).toHaveURL(/\/login$/);

  // The Operations person is also given Finance, to be the second pair of eyes.
  const opsId = await withDb(async (db) => {
    const r = await db.query<{ id: string }>('SELECT id FROM users WHERE email = $1', [ops.email]);
    return r.rows[0]!.id;
  });
  await seedApi('POST', `/admin/users/${opsId}/roles`, { role: 'FINANCE' }, admin);
  await signIn(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Pay additions' }).click();
  await page.getByLabel('Market', { exact: true }).selectOption({ label: branch.marketLabel });
  await row.getByRole('button', { name: 'Approve' }).click();
  await expect(row.locator('[data-status]')).toHaveAttribute('data-status', 'APPROVED');
  // Approval records it in the books, so it can no longer be reversed here.
  await expect(row.getByRole('button', { name: 'Reverse the whole addition' })).toHaveCount(0);
  const personalRate = page.getByRole('row', { name: /Covers a far district/ });
  await personalRate.getByRole('button', { name: 'Approve' }).click();
  await expect(personalRate.locator('[data-status]')).toHaveAttribute('data-status', 'CURRENT');
});

test('an administrator finds an order by its reference and cancels it while it is prepared', async ({
  page,
}) => {
  test.setTimeout(120_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);
  // A cash order the branch accepted and is preparing (seeded through the real API).
  const branch = await seedDeliveryBranch();
  const orderId = await placeOrder(branch, { deliveryInstructions: ['DO_NOT_RING'] });
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  const ref = await orderRefOf(orderId);

  await test.step('the order is found by its reference; the detail shows the customer contact', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await page.getByRole('button', { name: 'Verify' }).click();
    await openPage(page, 'Orders');
    await expect(page.getByRole('heading', { name: 'Orders', level: 1 })).toBeVisible();
    await page.getByLabel('Order number or customer phone').fill(ref);
    await page.getByRole('button', { name: 'Find' }).click();
    const row = page.getByTestId(`order-${orderId}`);
    await expect(row.locator('[data-status]')).toHaveAttribute('data-status', 'PREPARING');
    await row.getByRole('link', { name: ref }).click();
    await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'PREPARING');
    await expect(page.getByTestId('contact-phone')).toContainText('+967');
    await expect(page.getByTestId('delivery-instructions')).toContainText("Don't ring the bell");
    await expect(page.getByTestId('arrival')).toHaveText(/customer .*\d\d:\d\d–\d\d:\d\d/);
  });

  await test.step('cancelling needs a reason, a note and a choice for the prepared goods', async () => {
    const cancel = page.getByTestId('cancel-order');
    await expect(cancel).toBeDisabled();
    await page.getByTestId('cancel-reason').selectOption('STORE_CANNOT_FULFIL');
    await page
      .getByLabel('What happened and who asked (recorded in the audit log)')
      .fill('Branch called: milk spoiled');
    await expect(cancel).toBeDisabled();
    await page.getByLabel('Remove from stock (prepared, spoiled or damaged)').check();
    await cancel.click();
    await expect(page.getByRole('status')).toHaveText(`Order ${ref} cancelled.`);
    await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'CANCELLED');
    await expect(page.getByTestId('delivery-status')).toHaveAttribute('data-status', 'CANCELLED');
    await expect(page.getByTestId('cancellation')).toContainText('Goods removed from stock');
    await expect(page.getByTestId('payment-consequence')).toHaveText('Cash to collect voided');
    await expect(page.getByTestId('payment-status')).toContainText('Voided');
    await expect(page.getByTestId('cancel-order')).toHaveCount(0);
  });
});

test('data retention: dry run, then place and release a legal hold', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Data retention');
  await expect(page.getByRole('cell', { name: 'Courier location history' }).first()).toBeVisible();

  await page.getByRole('button', { name: 'Run a dry run' }).click();
  await expect(page.getByTestId('retention-run').first()).toContainText('Dry run');
  await expect(page.getByTestId('retention-run').first()).toContainText('Completed');

  const reason = `E2E hold ${randomInt(1_000_000)}`;
  await page.getByLabel('Applies to').selectOption('PLATFORM');
  await page.getByLabel('Reason', { exact: true }).fill(reason);
  await page.getByRole('button', { name: 'Place hold' }).click();
  const hold = page.getByTestId('retention-hold').filter({ hasText: reason });
  await expect(hold).toContainText('Active');
  await hold.getByLabel('Reason for release').fill('E2E finished');
  await hold.getByRole('button', { name: 'Release' }).click();
  await expect(hold).toContainText('Released');
});

test('failed jobs: review and retry an outbox event', async ({ page }) => {
  const id = await withDb(async (db) => {
    const result = await db.query<{ id: string }>(
      `INSERT INTO outbox_messages (id, event_type, aggregate_type, aggregate_id, payload, status, attempts, last_error)
       VALUES (gen_random_uuid(), 'test.failed_review', 'test', 'playwright', '{}', 'FAILED', 10, 'private provider token')
       RETURNING id`,
    );
    return result.rows[0]!.id;
  });
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Failed jobs');
  await expect(page.getByText(id)).toBeVisible();
  await expect(page.getByText('private provider token')).toHaveCount(0);
  await page
    .getByRole('row', { name: new RegExp(id) })
    .getByRole('button', { name: 'Details' })
    .click();
  await expect(page.getByText('Publish failed (details withheld)')).toBeVisible();
  await page.getByLabel('Reason for retry').fill('Recovered after provider outage');
  await page
    .getByRole('row', { name: new RegExp(id) })
    .getByRole('button', { name: 'Retry' })
    .click();
  await expect(page.getByText(id)).toHaveCount(0);
  const audit = await withDb((db) =>
    db.query(`SELECT id FROM audit_logs WHERE action = 'failed_job.retried' AND resource_id = $1`, [
      id,
    ]),
  );
  expect(audit.rowCount).toBe(1);
});

/**
 * T-DELIVERY-007 / T-WEB-007: Operations moves a picked-up order to another courier from the order
 * page (English), then records in Arabic that the new courier delivered it after a failed attempt.
 */
test('after pickup, custody moves to another courier and a late delivery is recorded', async ({
  page,
  context,
}) => {
  test.setTimeout(150_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);
  const branch = await seedDeliveryBranch();
  const online = async () => {
    const applicant = await courierApplicant(branch.cityId);
    await seedApi(
      'POST',
      `/admin/couriers/${applicant.userId}/approve`,
      { reason: 'E2E courier' },
      admin,
    );
    return { applicant, token: await courierOnline(applicant) };
  };
  const first = await online();
  const orderId = await placeOrder(branch);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await seedApi(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: first.applicant.userId, reason: 'E2E assignment' },
    admin,
  );
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(first.token, deliveryId, step);
  }
  const second = await online();
  await seedApi(
    'POST',
    `/courier/deliveries/${deliveryId}/messages`,
    { body: 'I am at the green door' },
    first.token,
    { 'Idempotency-Key': `e2e-${randomInt(0, 1e9)}` },
  );

  await test.step('the order page records the handover to the second courier', async () => {
    await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
    await expect(page).toHaveURL(/\/mfa\/verify$/);
    await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
    await page.getByRole('button', { name: 'Verify' }).click();
    await expect(page.getByTestId('roles')).toBeVisible();
    await page.goto(`/orders/${orderId}`);
    // T-DELIVERY-015: private words stay hidden until someone asks for them.
    const messages = page.getByTestId('delivery-messages');
    await expect(messages).toContainText('Each reading is recorded in the audit log.');
    await expect(messages).not.toContainText('green door');
    await messages.getByRole('button', { name: 'Show the messages' }).click();
    await expect(messages).toContainText('I am at the green door');
    const form = page.getByTestId('reassign-form');
    const move = form.getByRole('button', { name: 'Record the handover' });
    await form.getByRole('radio', { name: second.applicant.displayName }).check();
    await form
      .getByLabel('Why the courier changes (recorded in the audit log)')
      .fill('Motorbike broke down');
    await expect(move).toBeDisabled();
    await form.getByLabel('How the handover was verified').fill('Both couriers confirmed by phone');
    await move.click();
    await expect(page.getByRole('status')).toHaveText(
      `The delivery is now with ${second.applicant.displayName}.`,
    );
    await expect(page.getByTestId('custody-history')).toContainText(first.applicant.displayName);
    await expect(page.getByTestId('delivery-status')).toHaveAttribute('data-status', 'EN_ROUTE');
  });

  await courierStep(second.token, deliveryId, 'failed', { cause: 'CUSTOMER_REFUSED' });

  await test.step('in Arabic, support records that it was delivered later', async () => {
    await context.addCookies([
      { name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/', sameSite: 'Lax' },
    ]);
    await page.goto('/deliveries');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    const incident = page.getByTestId(`incident-${orderId}`);
    await incident.getByLabel('النتيجة').selectOption('DELIVERED_LATER_BY_SUPPORT');
    await incident.locator('select').nth(1).selectOption('UNDETERMINED');
    await incident.locator('input').first().fill('Customer confirmed receipt by phone');
    const resolve = incident.locator('button[type="submit"]');
    await expect(resolve).toBeDisabled();
    const expected = await withDb(async (db) => {
      const res = await db.query<{ minor: string }>(
        'SELECT expected_cash_minor::text AS minor FROM deliveries WHERE id = $1',
        [deliveryId],
      );
      return res.rows[0]!.minor;
    });
    // YER has two minor digits.
    await incident
      .getByLabel(/المبلغ الذي احتفظ به المندوب/)
      .fill(`${expected.slice(0, -2)}.${expected.slice(-2)}`);
    await resolve.click();
    await expect(incident).toHaveCount(0);
    await page.goto(`/orders/${orderId}`);
    await expect(page.getByTestId('order-status')).toHaveAttribute('data-status', 'COMPLETED');
    await expect(page.getByTestId('custody-history')).toBeVisible();
    await expect(page.getByTestId('reassign-form')).toHaveCount(0);
  });
});

test('a super admin adds an operator chain and sends a test message', async ({ page }) => {
  const suffix = Date.now().toString(36);
  const provider = `dev-${suffix}`;
  const operator = `op-${suffix}`;
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Messaging');

  await page.getByLabel('Name (lowercase letters, digits, hyphens)').first().fill(provider);
  await page.getByLabel('Type').selectOption('dev');
  await page.getByRole('button', { name: 'Add provider' }).click();
  await expect(page.getByTestId(`health-${provider}`)).toHaveText('No recent messages');

  await choose(page, 'operator-country', 'YE');
  await page.getByLabel('Name (lowercase letters, digits, hyphens)').last().fill(operator);
  await page.getByLabel('First digits, separated by commas').fill(String(Date.now()).slice(-8));
  await page.getByRole('button', { name: 'Add operator' }).click();
  await page.getByLabel('Applies to').selectOption('operator');
  // By role, not label: the <label> wraps the <select>, so its text includes the options and
  // an exact label match stops matching once an operator exists.
  await page
    .getByRole('combobox', { name: 'Mobile operator', exact: true })
    .selectOption({ label: `YE ${operator}` });
  await page.getByLabel('Add to chain, in order').selectOption({ label: provider });
  await page.getByRole('button', { name: 'Save chain' }).click();
  await expect(page.getByText(`Mobile operator: YE ${operator}`)).toBeVisible();

  await page
    .getByRole('combobox', { name: 'Provider', exact: true })
    .selectOption({ label: provider });
  await page.getByLabel('Phone number (starting with +)').fill('+967771234567');
  await page.getByRole('button', { name: 'Send test' }).click();
  await expect(page.getByRole('status')).toContainText('Accepted by the provider');
  await expect(page.getByTestId(`health-${provider}`)).toContainText('1 of 1 accepted');
  // The development provider has no receipts and reports no price: both are said, not guessed.
  await expect(page.getByTestId(`delivery-${provider}`)).toHaveText(
    'No delivery receipts: accepted does not mean delivered.',
  );
  await expect(page.getByTestId(`cost-${provider}`)).toContainText('Cost unknown for 1 messages');

  // Leave no routing behind: removing the operator removes its chain.
  await page
    .getByRole('listitem')
    .filter({ hasText: operator })
    .getByRole('button', { name: 'Remove (with its chain)' })
    .click();
  await expect(page.getByText(`Mobile operator: YE ${operator}`)).toHaveCount(0);

  await page
    .context()
    .addCookies([
      { name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/', sameSite: 'Lax' },
    ]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'إرسال رسالة تجريبية' })).toBeVisible();
});

test('a super admin configures a sandbox payment method', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Payment providers');
  await expect(page.getByRole('heading', { name: 'Payment providers' })).toBeVisible();
  await page.getByLabel('Adapter').selectOption('fake-sandbox');
  await page.getByLabel('Mode').selectOption('PRODUCTION');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  await expect(page.getByRole('alert')).toBeVisible();
  await page.getByLabel('Mode').selectOption('SANDBOX');
  await page.getByRole('button', { name: 'Add', exact: true }).click();
  const provider = page.getByTestId('payment-provider-fake-sandbox');
  await expect(provider).toContainText('Disabled');
  const paymentSecret = `payment-e2e-${randomInt(0, 1e9)}`;
  await provider.getByLabel('Replace secret').fill(paymentSecret);
  await provider.getByRole('button', { name: 'Save' }).click();
  await expect(provider).toContainText('Credentials saved');
  await expect(provider).not.toContainText(paymentSecret);
  await provider.getByRole('button', { name: 'Enable' }).click();
  await expect(provider).toContainText('Enabled');
  await provider.getByRole('button', { name: 'Test connection' }).click();
  await expect(provider.getByText('The provider accepts the saved key.')).toBeVisible();
  await expect(provider).toContainText('Health: Working');
  // New credentials: the old result no longer speaks for them.
  await provider.getByLabel('Replace secret').fill(`${paymentSecret}-new`);
  await provider.getByRole('button', { name: 'Save' }).click();
  await expect(provider).toContainText('Health: Not tested');
  await expect(provider.getByText('The provider accepts the saved key.')).toHaveCount(0);
  await choose(page, 'route-country', 'YE');
  await choose(page, 'route-currency', 'YER');
  // Nothing selected would remove the route, so it cannot be saved that way.
  const saveRoute = page.getByRole('button', { name: 'Save route' });
  await expect(saveRoute).toBeDisabled();
  await expect(page.getByText('Click a provider in this list to select it.')).toBeVisible();
  await page.getByLabel('Ordered providers').selectOption({ label: 'fake-sandbox (SANDBOX)' });
  await saveRoute.click();
  const route = page
    .getByRole('listitem')
    .filter({ hasText: /Card · YE · YER\s*: 0\. fake-sandbox/ });
  await expect(route).toBeVisible();
  // Removing a route is its own action and is asked first.
  await route.getByRole('button', { name: 'Remove', exact: true }).click();
  await route.getByRole('button', { name: 'Keep' }).click();
  await expect(route).toBeVisible();
  await route.getByRole('button', { name: 'Remove', exact: true }).click();
  await route.getByRole('button', { name: 'Yes, remove' }).click();
  await expect(route).toHaveCount(0);
  await saveRoute.click();
  await expect(route).toBeVisible();
  await page
    .context()
    .addCookies([
      { name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/', sameSite: 'Lax' },
    ]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'مزودو الدفع' })).toBeVisible();
});

/** T-WEB-006: staff find couriers and customers; lists mask contacts, profiles show the rest. */
test('Operations searches the courier and customer directories', async ({ page, context }) => {
  test.setTimeout(150_000);
  expect(opsAccount, 'runs after the second test created the Operations account').toBeDefined();
  const ops = opsAccount!;
  const token = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(token);
  const branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  await seedApi(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'Directory journey' },
    token,
  );
  const orderId = await placeOrder(branch);
  const customerName = `Directory ${randomInt(0, 1e9)}`;
  const customer = await withDb(async (db) => {
    const res = await db.query<{ id: string; phone: string }>(
      `UPDATE users u SET display_name = $2 FROM orders o
        WHERE o.id = $1 AND u.id = o.customer_id RETURNING u.id, u.phone`,
      [orderId, customerName],
    );
    return res.rows[0]!;
  });
  const masked = (phone: string) => `${'*'.repeat(phone.length - 4)}${phone.slice(-4)}`;

  await signIn(page, ops.email, ops.password);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ops.email, ops.totp));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toHaveAttribute('data-roles', /OPS_ADMIN/);

  await test.step('a courier is found by name and filtered; the profile shows the rest', async () => {
    await page.getByRole('link', { name: 'Courier directory' }).click();
    await page.getByLabel('Name or last digits of the phone').fill(applicant.displayName);
    await page.getByLabel('Approval status').selectOption('APPROVED');
    await page.getByRole('button', { name: 'Search' }).click();
    const row = page.getByTestId(`courier-row-${applicant.userId}`);
    await expect(row).toContainText(masked(applicant.phone));
    await expect(page.getByTestId('courier-directory')).not.toContainText(applicant.phone);
    expect(page.url()).not.toContain(applicant.phone.slice(-4));
    await page.getByLabel('Online').selectOption('true');
    await page.getByRole('button', { name: 'Search' }).click();
    await expect(page.getByText('Nobody matches.')).toBeVisible();
    await page.getByLabel('Online').selectOption('false');
    await page.getByRole('button', { name: 'Search' }).click();
    await row.getByRole('link', { name: applicant.displayName }).click();
    await expect(page.getByRole('heading', { level: 1 })).toHaveText(applicant.displayName);
    await expect(page.getByRole('main')).toContainText(applicant.phone);
    await expect(page.getByText('No delivery in progress.')).toBeVisible();
    await expect(page.getByTestId('profile-cash')).toContainText('YER');
  });

  await test.step('a customer is found by the end of the phone; the profile has the address', async () => {
    await page.getByRole('link', { name: 'Customers' }).click();
    await page.getByLabel('Name, email or last digits of the phone').fill(customer.phone.slice(-7));
    await page
      .getByLabel('Market')
      .selectOption({ label: branch.marketLabel.replace(', YER', '') });
    await page.getByRole('button', { name: 'Search' }).click();
    const row = page.getByTestId(`customer-row-${customer.id}`);
    await expect(row).toContainText(masked(customer.phone));
    const list = page.getByTestId('customer-directory');
    await expect(list).not.toContainText(customer.phone);
    await expect(list).not.toContainText('blue door');
    await row.getByRole('link', { name: customerName }).click();
    await expect(page.getByTestId('addresses')).toContainText('blue door');
    await expect(page.getByTestId('recent-orders')).toContainText(await orderRefOf(orderId));
    await expect(page.getByTestId('profile-cash-block')).toHaveAttribute('data-blocked', 'false');
  });

  await test.step('both directories read right to left in Arabic', async () => {
    await context.addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.goto('/courier-directory');
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'دليل المناديب' })).toBeVisible();
    await page.goto('/customers');
    await expect(page.getByRole('heading', { name: 'العملاء' })).toBeVisible();
  });
});

test('a super admin reviews accounting reports', async ({ page, context }) => {
  expect(adminTotp, 'runs after the first journey enrolled MFA').toBeDefined();
  const marketId = await withDb(async (db) => {
    const result = await db.query<{ id: string }>(
      `INSERT INTO markets (id, code, name, currency_code, country_code, cash_rounding_minor, updated_at)
       VALUES (gen_random_uuid(), $1, 'Accounting report test', 'YER', 'YE', 100, now())
       RETURNING id`,
      [`accounting-report-${randomInt(0, 1_000_000_000)}`],
    );
    return result.rows[0]!.id;
  });
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Accounting reports' }).click();
  await expect(page.getByRole('heading', { level: 1, name: 'Accounting reports' })).toBeVisible();
  await page.getByLabel('Market', { exact: true }).selectOption(marketId);
  await expect(page.getByTestId('report-sheet')).toBeVisible();
  await expect(page.getByTestId('report-sheet')).toContainText('Trial balance');
  for (const [format, start] of [
    ['xlsx', 'PK'],
    ['docx', 'PK'],
    ['pdf', '%PDF'],
  ] as const) {
    const download = page.waitForEvent('download');
    await page.getByTestId(`report-${format}`).click();
    const file = await download;
    expect(file.suggestedFilename()).toMatch(
      new RegExp(`^wassel-trial-balance-\\d{4}-\\d\\d-\\d\\d\\.${format}$`),
    );
    expect((await readFile(await file.path())).toString('latin1', 0, start.length)).toBe(start);
  }
  await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('general');
  const ledger = page.waitForEvent('download');
  await page.getByTestId('report-csv').click();
  expect((await ledger).suggestedFilename()).toMatch(
    /^wassel-general-ledger-\d{4}-\d\d-\d\d\.csv$/,
  );
  await context.addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
  await page.goto('/accounting');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'التقارير المحاسبية' })).toBeVisible();
});

test('a super admin runs ledger reports and downloads a CSV', async ({ page, context }) => {
  expect(adminTotp, 'runs after the first journey enrolled MFA').toBeDefined();
  const marketId = await withDb(async (db) => {
    const result = await db.query<{ id: string }>(
      `INSERT INTO markets (id, code, name, currency_code, country_code, cash_rounding_minor, updated_at)
       VALUES (gen_random_uuid(), $1, 'Ledger report test', 'YER', 'YE', 100, now())
       RETURNING id`,
      [`ledger-report-${randomInt(0, 1_000_000_000)}`],
    );
    return result.rows[0]!.id;
  });
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.getByRole('link', { name: 'Ledger reports' }).click();
  await expect(page.getByRole('heading', { name: 'Ledger reports' })).toBeVisible();
  // Nothing is asked before the market is chosen.
  await expect(page.getByTestId('report-not-ready')).toBeVisible();
  await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('suspense');
  await page.getByLabel('Market', { exact: true }).selectOption(marketId);
  await expect(page.getByTestId('report-sheet')).toContainText('YER');
  const download = page.waitForEvent('download');
  await page.getByTestId('report-csv').click();
  expect((await download).suggestedFilename()).toMatch(/^wassel-suspense-\d{4}-\d\d-\d\d\.csv$/);
  await page.getByRole('combobox', { name: 'Report', exact: true }).selectOption('custody');
  await expect(page.getByTestId('report-sheet')).toContainText('Cash held by couriers');
  await context.addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
  await page.goto('/ledger-reports');
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'تقارير دفتر الأستاذ' })).toBeVisible();
});

test('a super admin designs the reports and sees them before saving', async ({ page }) => {
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Report design');
  // Another name than an earlier run on the same database saved.
  const company = `E2E Company ${randomInt(1e6)}`;
  const paper = page.getByTestId('report-sheet');
  await expect(paper).toBeVisible();
  await page.getByTestId('design-companyNameEn').fill(company);
  await expect(paper).toContainText(company);
  // On a phone a wide table scrolls inside the paper: neither the paper nor the page gets wider.
  const desktop = page.viewportSize()!;
  await page.setViewportSize({ width: 390, height: 844 });
  for (const box of [paper, page.locator('html')])
    await expect
      .poll(() => box.evaluate((element) => element.scrollWidth - element.clientWidth))
      .toBeLessThanOrEqual(1);
  await page.setViewportSize(desktop);
  // Nothing is saved without a reason.
  await expect(page.getByTestId('design-save')).toBeDisabled();
  await page.getByTestId('design-reason').fill('E2E design');
  await page.getByTestId('design-save').click();
  await expect(page.getByTestId('design-saved')).toBeVisible();
  await page.reload();
  await expect(page.getByTestId('design-companyNameEn')).toHaveValue(company);
});

/**
 * T-NOTIFY-002: a super administrator writes a text for the sign-in code SMS of one country,
 * previews it (a refused variable, then a valid text), publishes two versions, rolls back to the
 * first, and sees the page in Arabic (right to left). Each step is audited.
 */
test('a super admin drafts, previews, publishes and rolls back a notification template', async ({
  page,
}) => {
  // A country of its own: versions of a template are never deleted, so a run on the same database
  // would find those of the last one.
  const letters = () => String.fromCharCode(65 + randomInt(26));
  const country = `${letters()}${letters()}`;
  await withDb((db) =>
    db.query(
      `INSERT INTO countries (code, name_en, name_ar, dial_code, default_language, updated_at)
       VALUES ($1, $2, $2, '999', 'ar', now()) ON CONFLICT (code) DO NOTHING`,
      [country, `E2E ${country}`],
    ),
  );
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await openPage(page, 'Notification templates');
  await expect(page.getByRole('heading', { name: 'Notification templates' })).toBeVisible();

  await page.getByRole('combobox', { name: 'Message', exact: true }).selectOption('auth.otp');
  await page.getByRole('combobox', { name: 'Channel', exact: true }).selectOption('SMS');
  await page.getByRole('combobox', { name: 'Language', exact: true }).selectOption('en');
  await page.getByRole('combobox', { name: 'Applies to', exact: true }).selectOption('COUNTRY');
  await choose(page, 'template-country', country);
  await expect(page.getByTestId('template-state')).toContainText('built-in text is used');
  await expect(page.getByTestId('template-built-in')).toContainText('Wassel code');
  await expect(page.getByTestId('template-variables')).toContainText('{{code}}');

  // A variable the platform does not offer is refused in the preview and cannot be saved.
  const text = page.getByRole('textbox', { name: 'Text', exact: true });
  await text.fill('{{constructor}} {{code}}');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByTestId('template-issues')).toContainText('Unknown variable: constructor');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByRole('alert')).toBeVisible();

  const version = (n: number) => page.getByTestId(`version-${n.toString()}`);
  await text.fill('Your Wassel code is {{code}}');
  await page.getByRole('button', { name: 'Preview' }).click();
  await expect(page.getByTestId('template-preview')).toHaveText('Your Wassel code is 123456');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByTestId('version-status-1')).toHaveText('Draft');
  await version(1).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('version-status-1')).toHaveText('Published');
  await expect(page.getByTestId('template-state')).toContainText('Version 1 is published');

  await text.fill('Wassel: use {{code}} to sign in');
  await page.getByRole('button', { name: 'Save draft' }).click();
  await expect(page.getByTestId('version-status-2')).toHaveText('Draft');
  await version(2).getByRole('button', { name: 'Publish', exact: true }).click();
  await expect(page.getByTestId('version-status-2')).toHaveText('Published');
  await expect(page.getByTestId('version-status-1')).toHaveText('Archived');

  // Rolling back publishes a new version copied from version 1; nothing is rewritten.
  await version(1).getByRole('button', { name: 'Publish again (rollback)' }).click();
  await expect(page.getByTestId('version-status-3')).toHaveText('Published');
  await expect(version(3)).toContainText('copied from version 1');
  await expect(version(3)).toContainText('Your Wassel code is {{code}}');
  await expect(page.getByTestId('version-status-2')).toHaveText('Archived');

  const audit = await withDb((db) =>
    db.query<{ action: string }>(
      `SELECT a.action FROM audit_logs a JOIN notification_templates t ON t.id::text = a.resource_id
        WHERE t.country = $1 ORDER BY a.occurred_at`,
      [country],
    ),
  );
  expect(audit.rows.map((r) => r.action)).toEqual([
    'notification_template.draft_saved',
    'notification_template.published',
    'notification_template.draft_saved',
    'notification_template.published',
    'notification_template.rolled_back',
  ]);

  // Take it out of use again, then look at the page in Arabic.
  await version(3).getByRole('button', { name: 'Archive' }).click();
  await expect(page.getByTestId('template-state')).toContainText('built-in text is used');
  await page
    .context()
    .addCookies([
      { name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/', sameSite: 'Lax' },
    ]);
  await page.reload();
  await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
  await expect(page.getByRole('heading', { name: 'قوالب الإشعارات' })).toBeVisible();
});

/**
 * R10 Finance journeys. Two Finance staff (A and B) work in two browsers on a seeded market:
 * 1,000.00 YER is owed to one merchant. Every pair of steps needs two different people.
 */
let finA: FinanceStaff | undefined;
let finB: FinanceStaff | undefined;
let finWorld: FinanceWorld | undefined;
let finStatementId: string | undefined;

/** Clicks until the page reacts: a click before hydration does nothing. */
async function openForm(page: import('@playwright/test').Page, button: string, form: string) {
  await expect(async () => {
    await page.getByTestId(button).click();
    await expect(page.getByTestId(form)).toBeVisible({ timeout: 2_000 });
  }).toPass({ timeout: 20_000 });
}

async function openStatement(page: import('@playwright/test').Page, id: string) {
  await page.goto(`/finance/statements/${id}`);
  await expect(page.getByTestId('statement-net')).toBeVisible();
}

test('Finance: a statement needs two people, then a partial payout is paid in two steps', async ({
  page,
  browser,
}) => {
  test.setTimeout(420_000);
  expect(adminTotp, 'runs after the first journey enrolled MFA').toBeDefined();
  const admin = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(admin);
  finWorld = await seedFinanceWorld(admin);
  finA = await createFinanceStaff('a');
  finB = await createFinanceStaff('b');
  const world = finWorld;
  const a = finA;
  const b = finB;
  const pageB = await (await browser.newContext({ storageState: undefined })).newPage();
  await pageB
    .context()
    .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);

  await test.step('A builds a statement with a manual run (after confirming identity)', async () => {
    await financeSignIn(page, a);
    await makeStale(a.email);
    await page.getByRole('link', { name: 'Finance' }).click();
    await page.getByTestId('finance-tabs').getByRole('link', { name: 'Statements' }).click();
    // The overview has its own Market select and stays on screen until this page is ready (the URL
    // changes first): choosing there would cancel the navigation.
    await expect(page).toHaveURL(/\/finance\/statements/);
    await expect(page.getByRole('heading', { name: 'Settlement statements' })).toBeVisible();
    await page.getByLabel('Market', { exact: true }).selectOption({ label: world.marketLabel });
    await expect(page.getByTestId('act-run.create')).toBeVisible();
    await page.getByLabel('Cutoff (date and time)').fill(localNow());
    await page.getByTestId('act-run.create').click();
    await confirmStepUp(page, a);
    await page.getByTestId('act-run.create').click();
    await expect(page.getByText('The run was queued')).toBeVisible();
    finStatementId = await waitForStatement(world.merchantId);
    await openStatement(page, finStatementId);
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'DRAFT');
    await expect(page.getByTestId('statement-net')).toContainText('1,000.00 YER');
  });

  await test.step('A submits it; A cannot approve it, B can', async () => {
    await page.getByTestId('act-statement.submit').click();
    await page.getByTestId('submit-statement.submit').click();
    await expect(page.getByTestId('status').first()).toHaveAttribute(
      'data-status',
      'PENDING_APPROVAL',
    );
    const note = page.getByTestId('four-eyes-statement.approve');
    await expect(note).toContainText('A different person must approve it');
    await expect(note.getByRole('button', { name: 'Approve' })).toBeDisabled();

    await financeSignIn(pageB, b);
    await openStatement(pageB, finStatementId!);
    await expect(pageB.getByTestId('four-eyes-statement.approve')).toHaveCount(0);
    await pageB.getByTestId('act-statement.approve').click();
    await pageB.getByTestId('submit-statement.approve').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'APPROVED');
  });

  await test.step('A proposes a payout destination; B verifies it; details stay masked', async () => {
    await page.goto(`/finance/destinations?marketId=${world.marketId}`);
    await openForm(page, 'act-destination.propose', 'form-destination.propose');
    const form = page.getByTestId('form-destination.propose');
    await form.getByLabel('Market', { exact: true }).selectOption({ label: world.marketLabel });
    await choose(form, 'destination-party', world.merchantId);
    await form.getByLabel('Account holder name').fill('E2E Holder');
    await form.getByLabel('Bank name').fill('E2E Bank');
    await form.getByLabel('Account number').fill('ACCT99887766');
    await page.getByTestId('submit-destination.propose').click();
    await expect(page.getByTestId('destination-proposed')).toBeVisible();
    const row = page.getByTestId('destinations-table').getByRole('row').nth(1);
    await expect(row).toContainText('Waiting for verification');
    await expect(row.getByTestId('four-eyes-destination.verify')).toContainText(
      'A different person must verify it',
    );
    await expect(page.locator('body')).not.toContainText('ACCT99887766');

    await pageB.goto(`/finance/destinations?marketId=${world.marketId}`);
    const rowB = pageB.getByTestId('destinations-table').getByRole('row').nth(1);
    await rowB.getByTestId('act-destination.verify').click();
    await rowB.getByTestId('submit-destination.verify').click();
    await expect(rowB).toContainText('Verified');
    await expect(pageB.locator('body')).not.toContainText('ACCT99887766');
  });

  await test.step('A prepares a partial payout of 400.00; B approves; A records it sent; B confirms', async () => {
    await openStatement(page, finStatementId!);
    await page.getByTestId('act-payout.prepare').click();
    await page.getByTestId('prepare-destination').selectOption({ index: 1 });
    await page.getByTestId('prepare-amount').fill('400');
    await page.getByTestId('submit-payout.prepare').click();
    await expect(page.getByTestId('payout-prepared')).toBeVisible();
    await expect(page.getByTestId('statement-reserved')).toContainText('400.00 YER');
    await expect(page.getByTestId('statement-outstanding')).toContainText('600.00 YER');

    await page.getByTestId('statement-related').getByRole('link').first().click();
    await expect(page.getByTestId('payout-amount')).toContainText('400.00 YER');
    await expect(page.getByTestId('four-eyes-payout.approve')).toContainText(
      'You prepared this payout',
    );
    const payoutUrl = page.url();
    await pageB.goto(payoutUrl);
    await pageB.getByTestId('act-payout.approve').click();
    await pageB.getByTestId('submit-payout.approve').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'APPROVED');

    await page.reload();
    await page.getByTestId('act-payout.markSent').click();
    await page.getByLabel('Bank reference').fill('TR-1001');
    await page.getByTestId('submit-payout.markSent').click();
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'PROCESSING');
    await expect(page.getByTestId('four-eyes-payout.confirm')).toContainText(
      'A different person must confirm it arrived',
    );
    await expect(page.getByTestId('waiting-confirm')).toBeVisible();

    await pageB.reload();
    await pageB.getByTestId('act-payout.confirm').click();
    await pageB.getByLabel(/Evidence reference/).fill('LINE-77');
    await pageB.getByTestId('submit-payout.confirm').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'SUCCEEDED');
  });

  await test.step('the statement is partly paid: 400.00 paid, 600.00 outstanding', async () => {
    await openStatement(page, finStatementId!);
    await expect(page.getByTestId('status').first()).toHaveAttribute(
      'data-status',
      'PARTIALLY_PAID',
    );
    await expect(page.getByTestId('statement-paid')).toContainText('400.00 YER');
    await expect(page.getByTestId('statement-outstanding')).toContainText('600.00 YER');
  });

  await test.step('the console is Arabic and right to left', async () => {
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await openStatement(page, finStatementId!);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'المالية' })).toBeVisible();
    await expect(page.getByTestId('statement-paid')).toContainText('400.00');
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  });
  await pageB.context().close();
});

test('Finance: an UNKNOWN payout blocks a second payment until the outcome is confirmed', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  expect(finA && finB && finWorld && finStatementId, 'runs after the partial payout').toBeTruthy();
  const a = finA!;
  const b = finB!;
  const pageB = await (await browser.newContext()).newPage();
  await pageB
    .context()
    .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  await financeSignIn(page, a);
  await financeSignIn(pageB, b);
  await openStatement(page, finStatementId!);

  await test.step('A prepares 300.00, B approves, A records it sent and reports the outcome unknown', async () => {
    await page.getByTestId('act-payout.prepare').click();
    await page.getByTestId('prepare-destination').selectOption({ index: 1 });
    await page.getByTestId('prepare-amount').fill('300');
    await page.getByTestId('submit-payout.prepare').click();
    await expect(page.getByTestId('payout-prepared')).toBeVisible();
    const preparedId = await withDb(async (db) => {
      const r = await db.query<{ id: string }>(
        `SELECT p.id FROM settlement_payouts p
           JOIN settlement_payout_allocations a ON a.payout_id = p.id
          WHERE a.statement_id = $1 AND p.status = 'PREPARED'`,
        [finStatementId],
      );
      return r.rows[0]!.id;
    });
    await page.goto(`/finance/payouts/${preparedId}`);
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'PREPARED');
    const payoutUrl = page.url();
    await pageB.goto(payoutUrl);
    await pageB.getByTestId('act-payout.approve').click();
    await pageB.getByTestId('submit-payout.approve').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'APPROVED');
    await page.reload();
    await page.getByTestId('act-payout.markSent').click();
    await page.getByLabel('Bank reference').fill('TR-1002');
    await page.getByTestId('submit-payout.markSent').click();
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'PROCESSING');
    await page.getByTestId('act-payout.reportUnknown').click();
    await page.getByTestId('submit-payout.reportUnknown').click();
    await expect(page.getByTestId('status').first()).toHaveAttribute('data-status', 'UNKNOWN');
    await expect(page.getByTestId('unknown-banner')).toContainText('do not pay again');
  });

  await test.step('the case is listed and the statement offers no new payout', async () => {
    await page.getByRole('link', { name: 'Payout cases', exact: true }).click();
    await expect(page.getByTestId('cases-table')).toContainText('Outcome unknown');
    await openStatement(page, finStatementId!);
    await expect(page.getByTestId('status').first()).toHaveAttribute(
      'data-status',
      'PAYOUT_UNKNOWN',
    );
    await expect(page.getByTestId('act-payout.prepare')).toHaveCount(0);
  });

  await test.step('B confirms with evidence; the statement is paid 700.00 of 1,000.00', async () => {
    await pageB.reload();
    await pageB.getByTestId('act-payout.confirm').click();
    await pageB.getByLabel(/Evidence reference/).fill('LINE-88');
    await pageB.getByTestId('submit-payout.confirm').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'SUCCEEDED');
    await openStatement(page, finStatementId!);
    await expect(page.getByTestId('status').first()).toHaveAttribute(
      'data-status',
      'PARTIALLY_PAID',
    );
    await expect(page.getByTestId('statement-paid')).toContainText('700.00 YER');
    await expect(page.getByTestId('statement-outstanding')).toContainText('300.00 YER');
  });
  await pageB.context().close();
});

test('Finance: after a bank return the account is verified again before the next payout', async ({
  page,
  browser,
}) => {
  test.setTimeout(300_000);
  expect(finA && finB && finWorld && finStatementId, 'runs after the payout journeys').toBeTruthy();
  const a = finA!;
  const b = finB!;
  const world = finWorld!;
  const paidId = await withDb(async (db) => {
    const r = await db.query<{ id: string }>(
      `SELECT id FROM settlement_payouts WHERE party_id = $1 AND status = 'SUCCEEDED'
       ORDER BY created_at LIMIT 1`,
      [world.merchantId],
    );
    return r.rows[0]!.id;
  });
  const pageB = await (await browser.newContext()).newPage();
  await pageB
    .context()
    .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  await financeSignIn(page, a);
  await financeSignIn(pageB, b);

  await test.step('A proposes the bank return with evidence, B approves it', async () => {
    await page.goto(`/finance/payouts/${paidId}`);
    await openForm(page, 'act-payout.returnPropose', 'form-payout.returnPropose');
    await page.getByTestId('form-payout.returnPropose').getByRole('textbox').fill('RETURN-1');
    await page
      .getByTestId('evidence-upload')
      .locator('input[type=file]')
      .setInputFiles({
        name: 'return.pdf',
        mimeType: 'application/pdf',
        buffer: Buffer.from('%PDF-1.4\n%%EOF\n'),
      });
    await expect(page.getByTestId('evidence-attached')).toBeVisible();
    await page.getByTestId('submit-payout.returnPropose').click();
    await expect(page.getByTestId('form-payout.returnPropose')).toHaveCount(0);
    await pageB.goto(`/finance/payouts/${paidId}`);
    await pageB.getByTestId('act-payout.returnApprove').click();
    await pageB.getByTestId('submit-payout.returnApprove').click();
    await expect(pageB.getByTestId('status').first()).toHaveAttribute('data-status', 'RETURNED');
  });

  await test.step('the destination shows why, and no payout is prepared to it', async () => {
    await openStatement(page, finStatementId!);
    await page.getByTestId('act-payout.prepare').click();
    await expect(page.getByText('Verify it again on the Destinations page')).toBeVisible();
    await page.goto(`/finance/destinations?marketId=${world.marketId}`);
    const row = page.getByTestId('destinations-table').getByRole('row').nth(1);
    await expect(row).toContainText('Verify again');
    await expect(row.getByTestId('reverification')).toContainText(
      'The bank returned a payout to this account',
    );
    await expect(row.getByRole('link', { name: 'See the returned payout' })).toBeVisible();
    // A proposed the destination, so A may not verify it, as the first time.
    await expect(row.getByTestId('four-eyes-destination.verify')).toBeVisible();
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.reload();
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(row).toContainText('يلزم التحقق من جديد');
    await expect(row.getByTestId('reverification')).toContainText('أرجع البنك دفعة');
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  });

  await test.step('B verifies it again', async () => {
    await pageB.goto(`/finance/destinations?marketId=${world.marketId}`);
    const rowB = pageB.getByTestId('destinations-table').getByRole('row').nth(1);
    await rowB.getByTestId('act-destination.verify').click();
    await rowB.getByTestId('submit-destination.verify').click();
    await expect(rowB.getByTestId('status')).toHaveAttribute('data-status', 'VERIFIED');
    await expect(rowB.getByTestId('reverification')).toHaveCount(0);
  });
  await pageB.context().close();
});

test('Finance: an adjustment is proposed by one person and approved by another', async ({
  page,
  browser,
}) => {
  test.setTimeout(240_000);
  expect(finA && finB && finWorld, 'runs after the partial payout').toBeTruthy();
  const a = finA!;
  const b = finB!;
  const world = finWorld!;
  const pageB = await (await browser.newContext()).newPage();
  await pageB
    .context()
    .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  await financeSignIn(page, a);
  await financeSignIn(pageB, b);

  await page.goto(`/finance/adjustments?marketId=${world.marketId}`);
  await openForm(page, 'act-adjustment.propose', 'form-adjustment.propose');
  const form = page.getByTestId('form-adjustment.propose');
  await form.getByTestId('adjustment-kind').selectOption('MERCHANT_GOODWILL_CREDIT');
  await form.getByLabel('Market', { exact: true }).selectOption({ label: world.marketLabel });
  await choose(form, 'adjustment-party', world.merchantId);
  await form.getByTestId('adjustment-amount').fill('50');
  await form.getByTestId('adjustment-reason').fill('Goodwill for a late payout');
  // An evidence file goes straight to storage; the form then carries only its id.
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  await form
    .getByTestId('evidence-input')
    .setInputFiles({ name: 'goodwill.png', mimeType: 'image/png', buffer: png });
  await expect(form.getByTestId('evidence-attached')).toContainText('goodwill.png');
  await page.getByTestId('submit-adjustment.propose').click();
  await expect(page.getByTestId('adjustment-proposed')).toBeVisible();
  const row = page.getByTestId('adjustments-table').getByRole('row').nth(1);
  await expect(row).toContainText('Waiting for approval');
  await expect(row).toContainText('50.00 YER');
  await expect(row.getByTestId('four-eyes-adjustment.approve')).toContainText(
    'A different person must approve it',
  );

  await pageB.goto(`/finance/adjustments?marketId=${world.marketId}`);
  const rowB = pageB.getByTestId('adjustments-table').getByRole('row').nth(1);
  await rowB.getByTestId('act-adjustment.approve').click();
  await rowB.getByTestId('submit-adjustment.approve').click();
  await expect(rowB).toContainText('Approved and posted');
  await expect(rowB).toContainText('claims the posting');
  await pageB.context().close();
});

/**
 * T-SUPPORT-001 / T-WEB-009: from an order, staff open a ticket for the customer, write an
 * internal note, reply, take it and resolve it; the audit log shows the changes and none of the
 * text.
 */
test('staff work a support ticket from an order to resolution and see it in the audit log', async ({
  page,
}) => {
  test.setTimeout(120_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  setSeedToken(
    await adminApiToken(ADMIN_EMAIL, ADMIN_PASSWORD, await nextCode(ADMIN_EMAIL, adminTotp!)),
  );
  const branch = await seedDeliveryBranch();
  const orderId = await placeOrder(branch);
  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toBeVisible();

  await test.step('a ticket is opened from the order, internal by default', async () => {
    await page.goto(`/orders/${orderId}`);
    const panel = page.getByTestId('order-tickets');
    await panel.getByRole('button', { name: 'New ticket / note' }).click();
    await page.getByTestId('new-ticket-audience').selectOption('CUSTOMER');
    await page.getByTestId('new-ticket-subject').fill('Cold food');
    await page.getByTestId('new-ticket-body').fill('Called by phone about the order.');
    await page.getByTestId('create-ticket').click();
    await expect(panel.getByRole('status')).toHaveText(/Ticket \d+ created\./);
    await panel.getByRole('link').first().click();
    await expect(page).toHaveURL(/\/support\/[0-9a-f-]{36}$/);
    await expect(page.getByTestId('ticket-order')).toBeVisible();
  });
  const ticketId = page.url().split('/').pop()!;
  const thread = page.getByTestId('thread');

  await test.step('an internal note, then a reply the customer can read', async () => {
    await page.getByTestId('message-body').fill('E2E internal note: check the courier bag.');
    await page.getByTestId('send-message').click();
    await expect(
      thread.locator('li[data-visibility="INTERNAL"]').filter({ hasText: 'courier bag' }),
    ).toBeVisible();

    await page.getByLabel('Reply to the requester').check();
    await page.getByTestId('message-body').fill('E2E reply: we are looking into it.');
    await page.getByTestId('send-message').click();
    await expect(
      thread.locator('li[data-visibility="PUBLIC"]').filter({ hasText: 'looking into it' }),
    ).toBeVisible();
  });

  await test.step('assigned to me, then resolved with a note', async () => {
    await page.getByTestId('assign-me').click();
    await expect(page.getByTestId('ticket-assignee')).toHaveText('E2E Admin');
    await page.getByTestId('ticket-next-status').selectOption('RESOLVED');
    await expect(page.getByTestId('change-status')).toBeDisabled();
    await page.getByTestId('resolution-input').fill('Explained and apologised.');
    await page.getByTestId('change-status').click();
    await expect(page.getByTestId('resolution-note')).toContainText('Explained and apologised.');
  });

  await test.step('the audit log shows the changes and no message text', async () => {
    await openPage(page, 'Audit log');
    await page.getByTestId('audit-resourceId').fill(ticketId);
    await page.getByRole('button', { name: 'Search' }).click();
    const entries = page.getByTestId('audit-entries');
    for (const action of [
      'support.ticket_opened',
      'support.ticket_assigned',
      'support.ticket_status_changed',
    ]) {
      await expect(entries.locator(`tr[data-action="${action}"]`).first()).toBeVisible();
    }
    await expect(entries).not.toContainText('courier bag');
  });
});

test('Finance: the overview explains its figures, and a report downloads as CSV', async ({
  page,
}) => {
  test.setTimeout(240_000);
  expect(finA && finWorld, 'runs after the partial payout').toBeTruthy();
  const world = finWorld!;
  await page
    .context()
    .addCookies([{ name: 'dp_lang', value: 'en', domain: 'localhost', path: '/' }]);
  await financeSignIn(page, finA!);

  await test.step('Finance opens on the overview and picks the market', async () => {
    await page.getByRole('link', { name: 'Finance' }).click();
    await expect(page).toHaveURL(/\/finance\/overview/);
    await expect(async () => {
      await page.getByLabel('Market', { exact: true }).selectOption({ label: world.marketLabel });
      await expect(page.getByTestId('card-owedByPlatform')).toBeVisible({ timeout: 2_000 });
    }).toPass({ timeout: 20_000 });
    await expect(page.getByTestId('account-merchant_payable')).toContainText('YER');
    await expect(page.getByTestId('card-cash')).toContainText('YER');
    await expect(page.getByTestId('in-flight')).toBeVisible();
    await expect(page.getByTestId('month-result')).toContainText('YER');
    await expect(page.getByTestId('position-warning')).toHaveCount(0);
  });

  await test.step('an amount opens the ledger report that explains it', async () => {
    await page.getByTestId('account-merchant_payable').getByRole('link').click();
    await expect(page).toHaveURL(/\/ledger-reports\?.*report=payables/);
    await expect(page.getByTestId('report-sheet')).toContainText('YER');
  });

  await test.step('the payout report agrees with the ledger and downloads', async () => {
    await page.goto(`/finance/reports?marketId=${world.marketId}`);
    await expect(page.getByTestId('development-note')).toBeVisible();
    await expect(page.getByTestId('ledger-check')).toBeVisible();
    await expect(page.getByTestId('check-SETTLED')).toHaveAttribute('data-matches', 'true');
    await expect(page.getByTestId('ledger-mismatch')).toHaveCount(0);
    const download = page.waitForEvent('download');
    await page.getByTestId('csv-payouts').click();
    expect((await download).suggestedFilename()).toBe('finance-payouts.csv');
    // A refused download is said under the link.
    await page.route('**/api/finance-reports/csv?*', (route) =>
      route.fulfill({ status: 403, json: { error: { code: 'FORBIDDEN', message: 'No.' } } }),
    );
    await page.getByTestId('csv-payouts').click();
    await expect(page.getByTestId('csv-payouts-error')).toContainText('do not have permission');
    await page.unroute('**/api/finance-reports/csv?*');
  });

  await test.step('the overview is Arabic and right to left', async () => {
    await page
      .context()
      .addCookies([{ name: 'dp_lang', value: 'ar', domain: 'localhost', path: '/' }]);
    await page.goto(`/finance/overview?marketId=${world.marketId}`);
    await expect(page.locator('html')).toHaveAttribute('dir', 'rtl');
    await expect(page.getByRole('heading', { name: 'المالية' })).toBeVisible();
    await expect(page.getByRole('heading', { name: 'مستحقات على المنصة' })).toBeVisible();
    await expect(page.getByTestId('account-merchant_payable')).toContainText('YER');
  });
});

/**
 * T-REVIEW-001: a delivered order is reviewed through the real API; staff find it, hide it with a
 * reason (the branch loses its rating) and restore it.
 */
test('staff hide and restore a customer review', async ({ page }) => {
  test.setTimeout(150_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  const token = await adminApiToken(
    ADMIN_EMAIL,
    ADMIN_PASSWORD,
    await nextCode(ADMIN_EMAIL, adminTotp!),
  );
  setSeedToken(token);
  const branch = await seedDeliveryBranch();
  const orderId = await placeOrder(branch);
  const applicant = await courierApplicant(branch.cityId);
  await seedApi('POST', `/admin/couriers/${applicant.userId}/approve`, { reason: 'E2E' }, token);
  const courier = await courierOnline(applicant);
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await seedApi(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId: applicant.userId, reason: 'Reviews e2e' },
    token,
  );
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courier, deliveryId, step);
  }
  await courierStep(courier, deliveryId, 'delivered', { collectedMinor: '200000' });
  await reviewOrder(orderId, { storeRating: 1, courierRating: 2, comment: 'Arrived cold' });

  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toBeVisible();

  const review = page.getByTestId(`review-${orderId}`);
  await test.step('the review is listed with both ratings', async () => {
    await page.getByRole('link', { name: 'Reviews' }).click();
    await expect(review.getByTestId('store-rating')).toHaveText('Store 1/5');
    await expect(review.getByTestId('courier-rating')).toContainText('Courier 2/5');
    await expect(review.getByTestId('review-comment')).toHaveText('Arrived cold');
    await review.getByRole('button', { name: branch.storeName }).click();
    await expect(page.getByTestId('store-filter')).toHaveValue(branch.storeName);
    await expect(page.getByTestId('reviews').getByRole('listitem')).toHaveCount(1);
  });

  await test.step('it is hidden with a reason, then restored', async () => {
    await review.getByLabel('Reason (audited)').fill('Abusive wording');
    await review.getByRole('button', { name: 'Hide' }).click();
    await expect(review.getByTestId('hidden-note')).toContainText('Abusive wording');
    await review.getByLabel('Reason (audited)').fill('Reviewed again');
    await review.getByRole('button', { name: 'Restore' }).click();
    await expect(review.getByTestId('hidden-note')).toHaveCount(0);
  });
});

test('staff take down a cover and a product picture; customers no longer see them', async ({
  page,
}) => {
  test.setTimeout(150_000);
  expect(adminTotp, 'runs after the first test enrolled MFA').toBeDefined();
  setSeedToken(
    await adminApiToken(ADMIN_EMAIL, ADMIN_PASSWORD, await nextCode(ADMIN_EMAIL, adminTotp!)),
  );
  const branch = await seedDeliveryBranch();
  const png = Buffer.from(
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
    'base64',
  );
  const owner = branch.ownerToken;
  await seedApi(
    'PATCH',
    `/merchant/stores/${branch.storeId}`,
    {
      logoFileId: await uploadPicture('STORE_LOGO', png, owner),
      coverFileId: await uploadPicture('STORE_COVER', png, owner),
    },
    owner,
  );
  await seedApi(
    'PATCH',
    `/merchant/stores/${branch.storeId}/products/${branch.productId}`,
    { imageFileId: await uploadPicture('PRODUCT_IMAGE', png, owner) },
    owner,
  );

  await signIn(page, ADMIN_EMAIL, ADMIN_PASSWORD);
  await expect(page).toHaveURL(/\/mfa\/verify$/);
  await page.getByLabel('6-digit code').fill(await nextCode(ADMIN_EMAIL, adminTotp!));
  await page.getByRole('button', { name: 'Verify' }).click();
  await expect(page.getByTestId('roles')).toBeVisible();
  await page.goto(`/merchants/${branch.merchantId}`);
  const row = page.getByTestId(`branch-${branch.storeName}`);
  const cover = row.getByTestId('store-picture-cover');

  await test.step('nothing is deleted without a reason, or when staff keep it', async () => {
    await cover.getByRole('button', { name: 'Remove: Cover picture' }).click();
    await expect(cover.getByRole('button', { name: 'Delete the picture' })).toBeDisabled();
    await cover.getByRole('button', { name: 'Keep it' }).click();
    await expect(cover.getByRole('img', { name: 'Cover picture' })).toBeVisible();
  });

  await test.step('the cover and the product picture go, the logo stays', async () => {
    await cover.getByRole('button', { name: 'Remove: Cover picture' }).click();
    await cover.getByLabel('Reason for removing the picture').fill('Another brand');
    await cover.getByRole('button', { name: 'Delete the picture' }).click();
    await expect(cover).toHaveCount(0);
    await expect(row.getByTestId('store-picture-logo')).toBeVisible();

    await row.getByRole('button', { name: 'Products' }).click();
    const wrap = page.getByTestId('store-products').getByTestId('admin-product-Falafel wrap');
    await wrap.getByRole('button', { name: 'Remove: picture of Falafel wrap' }).click();
    await wrap.getByLabel('Reason for removing the picture').fill('Another brand');
    await wrap.getByRole('button', { name: 'Delete the picture' }).click();
    await expect(wrap).toContainText('No picture');
    const store = await seedApi<{ logoUrl: string | null; coverUrl: string | null }>(
      'GET',
      `/stores/${branch.storeId}`,
    );
    expect(store.logoUrl).not.toBeNull();
    expect(store.coverUrl).toBeNull();
    const menu = await seedApi<{ imageUrl: string | null }[]>(
      'GET',
      `/stores/${branch.storeId}/products`,
    );
    expect(menu.map((p) => p.imageUrl)).toEqual([null]);
  });
});
