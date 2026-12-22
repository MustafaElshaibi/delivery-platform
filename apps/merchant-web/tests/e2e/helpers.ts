import { createHmac, randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { expect, type Page } from '@playwright/test';
import * as OTPAuth from 'otpauth';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL, apiTestEnv } from './env';

/** Minimal JSON client for the real API (seeding only; the journey itself uses the browser). */
async function api<T>(
  method: string,
  path: string,
  body?: unknown,
  token?: string,
  headers: Record<string, string> = {},
): Promise<T> {
  const res = await fetch(`${API_URL}/api/v1${path}`, {
    method,
    headers: {
      'content-type': 'application/json',
      ...(token ? { authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  const json = (await res.json()) as { data?: T; error?: { code: string } };
  if (!res.ok || json.data === undefined) {
    throw new Error(`${method} ${path} → ${res.status} ${json.error?.code ?? ''}`);
  }
  return json.data;
}

/** D-004 hierarchy: Yemen is seeded INACTIVE; activate it once and create a region for this run. */
/**
 * D-004 readiness: a market is activated only once configured. Development fixture pricing
 * (never production) and a fixture courier cash limit, then activation. Seeds that need other
 * fees add newer rule versions, which win.
 */
async function activateConfigured(marketId: string, token: string): Promise<void> {
  await api(
    'POST',
    '/admin/pricing/delivery-fee-rules',
    { scope: 'MARKET', scopeId: marketId, deliveryFeeMinor: '50000', fixture: true },
    token,
  );
  await api(
    'POST',
    '/admin/pricing/commission-rules',
    { scope: 'MARKET', scopeId: marketId, strategy: 'PERCENTAGE', rateBps: 1000, fixture: true },
    token,
  );
  await api(
    'POST',
    '/admin/courier-payout-rules',
    { scope: 'MARKET', scopeId: marketId, strategy: 'FIXED', baseMinor: '60000', fixture: true },
    token,
  );
  await api(
    'PUT',
    `/admin/policies/courier.cash_limit/scopes/MARKET?subjectId=${marketId}`,
    {
      value: { limit: { amountMinor: '100000000', currency: 'YER' } },
      reason: 'E2E fixture limit',
      expectedRevision: 0,
    },
    token,
  );
  await api(
    'PATCH',
    `/admin/geo/markets/${marketId}`,
    { status: 'ACTIVE', reason: 'E2E market' },
    token,
  );
}

async function yemenRegion(token: string): Promise<string> {
  const countries = await api<{ code: string; status: string }[]>(
    'GET',
    '/admin/geo/countries',
    undefined,
    token,
  );
  if (countries.find((c) => c.code === 'YE')?.status !== 'ACTIVE') {
    await api('PATCH', '/admin/geo/countries/YE', { status: 'ACTIVE', reason: 'E2E' }, token);
  }
  const region = await api<{ id: string }>(
    'POST',
    '/admin/geo/countries/YE/regions',
    { code: `r-${randomInt(0, 1e9)}`, nameEn: 'Aden', nameAr: 'عدن', status: 'ACTIVE' },
    token,
  );
  return region.id;
}

export interface SeededMerchant {
  merchantId: string;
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
let adminSession: Promise<string> | undefined;

/**
 * The setup super administrator's access token. Signs in and enrols TOTP once per test file run
 * (global setup recreates the account every run); later calls reuse the same session.
 */
function adminToken(): Promise<string> {
  adminSession ??= (async () => {
    const login = await api<{ accessToken: string; mfa: string }>('POST', '/auth/login', {
      identifier: ADMIN_EMAIL,
      password: ADMIN_PASSWORD,
      clientType: 'ADMIN_WEB',
    });
    if (login.mfa === 'ENROLLMENT_REQUIRED') {
      const { secret } = await api<{ secret: string }>(
        'POST',
        '/me/mfa/totp/enroll',
        {},
        login.accessToken,
      );
      const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) });
      await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, login.accessToken);
    }
    return login.accessToken;
  })();
  return adminSession;
}

export async function seedMerchant(): Promise<SeededMerchant> {
  const token = await adminToken();

  const code = `mw-${randomInt(0, 1e9)}`;
  const market = await api<{ id: string }>(
    'POST',
    '/admin/geo/markets',
    {
      code,
      name: 'Aden (merchant e2e)',
      currencyCode: 'YER',
      countryCode: 'YE',
      cashRoundingMinor: '100',
    },
    token,
  );
  await activateConfigured(market.id, token);
  const city = await api<{ id: string }>(
    'POST',
    '/admin/geo/cities',
    {
      code,
      nameAr: 'عدن',
      nameEn: 'Aden',
      timezone: 'Asia/Aden',
      marketId: market.id,
      regionId: await yemenRegion(token),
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
  // Coverage is explicit (T-GEO-008): the E2E branch serves its whole city.
  await api(
    'PUT',
    `/admin/stores/${store.id}/coverage`,
    { mode: 'CITY_WIDE', reason: 'E2E branch serves its city' },
    token,
  );
  const ownerEmail = `owner-${randomInt(0, 1e9)}@example.test`;
  const invitation = await api<{ token: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/invitations`,
    { email: ownerEmail, role: 'OWNER', allBranches: true },
    token,
  );
  return {
    merchantId: merchant.id,
    merchantName,
    storeName,
    storeId: store.id,
    ownerEmail,
    ownerToken: invitation.token,
  };
}

/**
 * An account that exists before any invitation (T-AUTH-019): a customer who registered with a
 * phone and later has an (unverified) email on the account. Set directly in the test database.
 */
export async function existingCustomer(): Promise<{ email: string; password: string }> {
  const password = 'customer e2e passphrase';
  const email = `customer-${randomInt(0, 1e9)}@example.test`;
  const reg = await api<{ userId: string }>('POST', '/auth/register', {
    phone: `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`,
    password,
    displayName: 'Existing customer',
  });
  await withDb((db) => db.query('UPDATE users SET email = $1 WHERE id = $2', [email, reg.userId]));
  return { email, password };
}

/** Platform staff invite someone to a merchant; returns the one-time invitation code. */
export async function adminInvite(merchantId: string, email: string): Promise<string> {
  const invitation = await api<{ token: string }>(
    'POST',
    `/admin/merchants/${merchantId}/invitations`,
    { email, role: 'MANAGER', allBranches: true },
    await adminToken(),
  );
  return invitation.token;
}

/**
 * Stands in for the worker, which these tests do not run: gives the newest invitation code
 * challenge for `email` a known code, as the worker would when it sends the email. The real
 * delivery is covered by the API suite (merchant-invitations.int-spec.ts).
 */
export async function deliverInvitationCode(email: string): Promise<string> {
  const code = String(randomInt(0, 1_000_000)).padStart(6, '0');
  const secret = apiTestEnv().OTP_HMAC_SECRET;
  if (!secret) throw new Error('OTP_HMAC_SECRET is missing from the test configuration');
  await withDb(async (db) => {
    const { rows } = await db.query<{ id: string }>(
      `SELECT id FROM verification_challenges
        WHERE purpose = 'ACCEPT_INVITATION' AND target = $1 AND consumed_at IS NULL
        ORDER BY created_at DESC LIMIT 1`,
      [email],
    );
    const id = rows[0]?.id;
    if (!id) throw new Error(`No invitation code requested for ${email}`);
    const hash = createHmac('sha256', secret).update(`${id}:${code}`).digest('hex');
    await db.query(
      "UPDATE verification_challenges SET code_hash = $1, send_status = 'SENT', sent_at = now() WHERE id = $2",
      [hash, id],
    );
  });
  return code;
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

/** Crater, Aden: inside the service area the ordering seed creates. */
const CRATER = { lat: 12.7797, lng: 45.0367 };

export interface OrderingBranch {
  marketId: string;
  storeId: string;
  cityId: string;
  storeName: string;
  ownerEmail: string;
  productId: string;
  productName: string;
}

/**
 * An open restaurant ready to receive orders: active market with a service area, development
 * fixture pricing (fee and commission, never used in production), approved merchant, an ACTIVE
 * branch open all week, one product, and an owner who has accepted the invitation.
 */
export async function seedOrderingBranch(
  ownerPassword: string,
  options: { kind?: 'RESTAURANT' | 'GROCERY' } = {},
): Promise<OrderingBranch> {
  const token = await adminToken();
  const code = `ob-${randomInt(0, 1e9)}`;
  const market = await api<{ id: string }>(
    'POST',
    '/admin/geo/markets',
    {
      code,
      name: 'Aden (orders e2e)',
      currencyCode: 'YER',
      countryCode: 'YE',
      cashRoundingMinor: '100',
    },
    token,
  );
  await activateConfigured(market.id, token);
  const city = await api<{ id: string }>(
    'POST',
    '/admin/geo/cities',
    {
      code,
      nameAr: 'عدن',
      nameEn: 'Aden',
      timezone: 'Asia/Aden',
      marketId: market.id,
      regionId: await yemenRegion(token),
      status: 'ACTIVE',
    },
    token,
  );
  const ring = [
    [45.0, 12.75],
    [45.1, 12.75],
    [45.1, 12.85],
    [45.0, 12.85],
    [45.0, 12.75],
  ];
  await api(
    'POST',
    `/admin/geo/cities/${city.id}/service-areas`,
    {
      name: `Crater ${code}`,
      status: 'ACTIVE',
      boundary: { type: 'Polygon', coordinates: [ring] },
    },
    token,
  );
  await api(
    'POST',
    '/admin/pricing/delivery-fee-rules',
    { scope: 'MARKET', scopeId: market.id, deliveryFeeMinor: '50000', fixture: true },
    token,
  );
  await api(
    'POST',
    '/admin/pricing/commission-rules',
    { scope: 'MARKET', scopeId: market.id, strategy: 'PERCENTAGE', rateBps: 1000, fixture: true },
    token,
  );
  const merchant = await api<{ id: string }>(
    'POST',
    '/admin/merchants',
    { name: `Crater Grill ${code}`, marketId: market.id },
    token,
  );
  await api(
    'POST',
    `/admin/merchants/${merchant.id}/status`,
    { status: 'ACTIVE', reason: 'Documents verified (e2e)' },
    token,
  );
  const storeName = 'Crater Grill';
  const store = await api<{ id: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/stores`,
    {
      name: storeName,
      kind: options.kind ?? 'RESTAURANT',
      cityId: city.id,
      addressText: 'Queen Arwa Street, near the post office',
      location: CRATER,
      deliveryMode: 'PLATFORM_ONLY',
      prepTimeMinutes: 15,
    },
    token,
  );
  // Coverage is explicit (T-GEO-008): the E2E branch serves its whole city.
  await api(
    'PUT',
    `/admin/stores/${store.id}/coverage`,
    { mode: 'CITY_WIDE', reason: 'E2E branch serves its city' },
    token,
  );
  const ownerEmail = `grill-owner-${randomInt(0, 1e9)}@example.test`;
  const invitation = await api<{ token: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/invitations`,
    { email: ownerEmail, role: 'OWNER', allBranches: true },
    token,
  );
  await api('POST', '/merchant-invitations/accept', {
    token: invitation.token,
    password: ownerPassword,
    displayName: 'Grill Owner',
  });
  const owner = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: ownerEmail,
    password: ownerPassword,
    clientType: 'MERCHANT_WEB',
  });
  const ot = owner.accessToken;
  const allWeek = Array.from({ length: 7 }, (_, dayOfWeek) => ({
    dayOfWeek,
    opens: '00:00',
    closes: '24:00',
  }));
  await api('PUT', `/merchant/stores/${store.id}/hours`, { intervals: allWeek }, ot);
  await api('POST', `/merchant/stores/${store.id}/status`, { status: 'ACTIVE' }, ot);
  const category = await api<{ id: string }>(
    'POST',
    `/merchant/stores/${store.id}/categories`,
    { name: 'Wraps' },
    ot,
  );
  const productName = 'Falafel wrap';
  const product = await api<{ id: string }>(
    'POST',
    `/merchant/stores/${store.id}/products`,
    { categoryId: category.id, name: productName, priceMinor: '150000' },
    ot,
  );
  if (options.kind === 'GROCERY') {
    // Grocery branches track stock (D-010): count some in so orders can reserve it.
    const stock = await api<{ itemId: string; productId: string }[]>(
      'GET',
      `/merchant/stores/${store.id}/inventory`,
      undefined,
      ot,
    );
    const item = stock.find((s) => s.productId === product.id);
    if (!item) throw new Error('No stock row for the seeded grocery product');
    await api(
      'POST',
      `/merchant/stores/${store.id}/inventory/${item.itemId}/adjust`,
      { onHand: 50, reason: 'E2E opening stock' },
      ot,
    );
  }
  return {
    storeId: store.id,
    cityId: city.id,
    storeName,
    ownerEmail,
    marketId: market.id,
    productId: product.id,
    productName,
  };
}

/** The session of each seeded order's customer (to act as them later in a journey). */
const customerTokens = new Map<string, string>();

/** The order's customer reviews it, as the customer app does (T-REVIEW-001). */
export async function reviewOrder(
  orderId: string,
  review: { storeRating: number; courierRating?: number; comment?: string },
): Promise<void> {
  const token = customerTokens.get(orderId);
  if (!token) throw new Error(`No customer session for order ${orderId}`);
  await api('PUT', `/orders/${orderId}/review`, review, token, {
    'Idempotency-Key': `e2e-${randomUUID()}`,
  });
}

/**
 * A new customer places one cash order through the real API (register, address, cart, quote,
 * order). The phone is marked verified directly in the test database: the OTP flow itself is
 * covered by the API identity suite; only its outcome matters here (D-021 requires it).
 */
export async function placeOrder(
  branch: OrderingBranch,
  options: {
    quantity?: number;
    notes?: string;
    missingItemsPolicy?: 'REMOVE_AND_CONTINUE' | 'ASK_ME' | 'CANCEL_ORDER';
  } = {},
): Promise<string> {
  const phone = `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const reg = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password: 'customer e2e passphrase',
    displayName: 'Customer',
  });
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [reg.userId]),
  );
  const t = reg.accessToken;
  const address = await api<{ id: string }>(
    'POST',
    '/me/addresses',
    {
      label: 'Home',
      region: 'Aden',
      city: 'Aden',
      district: 'Crater',
      details: 'Crater, near the old market, blue door',
      location: CRATER,
      marketId: branch.marketId,
    },
    t,
  );
  await api(
    'POST',
    '/cart/items',
    { storeId: branch.storeId, productId: branch.productId, quantity: options.quantity ?? 1 },
    t,
  );
  const quote = await api<{ quoteId: string }>(
    'POST',
    '/checkout/quote',
    { addressId: address.id, paymentMethod: 'CASH' },
    t,
  );
  const order = await api<{ id: string }>(
    'POST',
    '/orders',
    {
      quoteId: quote.quoteId,
      addressId: address.id,
      paymentMethod: 'CASH',
      ...(options.notes ? { notes: options.notes } : {}),
      ...(options.missingItemsPolicy ? { missingItemsPolicy: options.missingItemsPolicy } : {}),
    },
    t,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
  customerTokens.set(order.id, t);
  return order.id;
}

/** Moves an order's acceptance deadline into the past (test database only). */
export async function passAcceptanceDeadline(orderId: string): Promise<void> {
  await withDb((db) =>
    db.query("UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = $1", [
      orderId,
    ]),
  );
}

async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: apiTestEnv().DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/**
 * An approved courier of the branch's city, signed in to the courier app and online next to the
 * branch (apply → Operations approves through the admin API → availability and location).
 */
export async function onlineCourier(
  branch: OrderingBranch,
): Promise<{ userId: string; token: string }> {
  const phone = `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
  const password = 'courier e2e passphrase';
  const reg = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password,
    displayName: 'Board Courier',
  });
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [reg.userId]),
  );
  await api(
    'POST',
    '/me/courier-application',
    { cityId: branch.cityId, vehicleType: 'MOTORCYCLE' },
    reg.accessToken,
  );
  await api(
    'POST',
    `/admin/couriers/${reg.userId}/approve`,
    { reason: 'Checked (e2e)' },
    await adminToken(),
  );
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: phone,
    password,
    clientType: 'COURIER_APP',
  });
  const token = login.accessToken;
  await api('PUT', '/courier/me/availability', { available: true }, token);
  await api(
    'POST',
    '/courier/me/location',
    { lat: CRATER.lat + 0.001, lng: CRATER.lng, recordedAt: new Date().toISOString() },
    token,
  );
  return { userId: reg.userId, token };
}

/** Operations assigns the courier through the admin API (T-DELIVERY-008). */
export async function adminAssign(deliveryId: string, courierId: string): Promise<void> {
  await api(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId, reason: 'Board e2e' },
    await adminToken(),
  );
}

/** PENDING → SEARCHING in the test database: this suite runs no worker, which does it for real. */
export async function startSearch(orderId: string): Promise<string> {
  return withDb(async (db) => {
    const r = await db.query<{ id: string }>(
      `UPDATE deliveries SET status = 'SEARCHING', version = version + 1,
              searching_since = now(), updated_at = now()
        WHERE order_id = $1 AND status = 'PENDING' RETURNING id`,
      [orderId],
    );
    if (!r.rows[0]) throw new Error(`no pending delivery for ${orderId}`);
    return r.rows[0].id;
  });
}

/** One courier-app step on a delivery. */
export async function courierStep(
  token: string,
  deliveryId: string,
  action: 'arrived' | 'picked-up' | 'departed' | 'delivered' | 'failed',
  body: object = {},
): Promise<void> {
  await api('POST', `/courier/deliveries/${deliveryId}/${action}`, body, token, {
    'Idempotency-Key': randomUUID(),
  });
}
