import { randomInt } from 'node:crypto';
import { expect, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL } from './env';

/** Minimal JSON client for the real API (seeding only; the journey itself uses the browser). */
async function api<T>(method: string, path: string, body?: unknown, token?: string): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: T; error?: { code: string } };
  if (!res.ok || json.data === undefined) {
    throw new Error(`${method} ${path} → ${res.status} ${json.error?.code ?? ''}`);
  }
  return json.data;
}

export interface SeededMerchant {
  merchantName: string;
  storeName: string;
  storeId: string;
  ownerEmail: string;
  ownerToken: string;
}

/**
 * Platform operations as the real admin API does them (D-004, D-022): the super admin signs in,
 * enrols TOTP, then creates an active market, city, approved merchant, a GROCERY branch (TRACKED
 * stock, D-010) and an owner invitation. The one-time invitation code is what the owner receives.
 */
export async function seedMerchant(): Promise<SeededMerchant> {
  const login = await api<{ accessToken: string; mfa: string }>('POST', '/auth/login', {
    identifier: ADMIN_EMAIL,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const token = login.accessToken;
  if (login.mfa === 'ENROLLMENT_REQUIRED') {
    const { secret } = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, token);
    const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
    await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, token);
  }

  const code = `mw-${randomInt(0, 1e9)}`;
  const market = await api<{ id: string }>(
    'POST',
    '/admin/geo/markets',
    { code, name: 'Aden (merchant e2e)', currencyCode: 'YER', cashRoundingMinor: '100' },
    token,
  );
  await api('PATCH', `/admin/geo/markets/${market.id}`, { status: 'ACTIVE' }, token);
  const city = await api<{ id: string }>(
    'POST',
    '/admin/geo/cities',
    {
      code,
      nameAr: 'عدن',
      nameEn: 'Aden',
      timezone: 'Asia/Aden',
      marketId: market.id,
      status: 'ACTIVE',
    },
    token,
  );
  const merchantName = `Crater Market ${code}`;
  const merchant = await api<{ id: string }>(
    'POST',
    '/admin/merchants',
    { name: merchantName, marketId: market.id },
    token,
  );
  await api(
    'POST',
    `/admin/merchants/${merchant.id}/status`,
    { status: 'ACTIVE', reason: 'Documents verified (e2e)' },
    token,
  );
  const storeName = 'Crater';
  const store = await api<{ id: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/stores`,
    {
      name: storeName,
      kind: 'GROCERY',
      cityId: city.id,
      addressText: 'Queen Arwa Street, near the post office',
      location: { lat: 12.7797, lng: 45.0367 },
      deliveryMode: 'PLATFORM_ONLY',
      prepTimeMinutes: 15,
    },
    token,
  );
  const ownerEmail = `owner-${randomInt(0, 1e9)}@example.test`;
  const invitation = await api<{ token: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/invitations`,
    { email: ownerEmail, role: 'OWNER', allBranches: true },
    token,
  );
  return { merchantName, storeName, storeId: store.id, ownerEmail, ownerToken: invitation.token };
}

/** Day of week (0 = Sunday) of `offsetDays` from now in the branch's zone. */
export function adenDay(offsetDays = 0): number {
  const weekday = new Intl.DateTimeFormat('en-US', {
    timeZone: 'Asia/Aden',
    weekday: 'short',
  }).format(new Date(Date.now() + offsetDays * 86_400_000));
  return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].indexOf(weekday);
}

/** "YYYY-MM-DDTHH:mm" wall time in Asia/Aden, `offsetMinutes` from now. */
export function adenLocal(offsetMinutes: number): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Asia/Aden',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
    hourCycle: 'h23',
  }).formatToParts(new Date(Date.now() + offsetMinutes * 60_000));
  const get = (t: string) => parts.find((p) => p.type === t)?.value ?? '';
  return `${get('year')}-${get('month')}-${get('day')}T${get('hour')}:${get('minute')}`;
}

/** Fills the login form once React has hydrated (the button is disabled before). */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
}
