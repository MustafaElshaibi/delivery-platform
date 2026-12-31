import { createHmac, randomInt, randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import pg from 'pg';
import { expect, type Locator, type Page } from '@playwright/test';
import { adminToken, api } from './admin-session';
import { apiTestEnv } from './env';

/** D-004 hierarchy: Yemen is seeded INACTIVE, and nothing below an inactive parent activates. */
async function activateYemen(token: string): Promise<void> {
  const countries = await api<{ code: string; status: string }[]>(
    'GET',
    '/admin/geo/countries',
    undefined,
    token,
  );
  if (countries.find((c) => c.code === 'YE')?.status !== 'ACTIVE') {
    await api('PATCH', '/admin/geo/countries/YE', { status: 'ACTIVE', reason: 'E2E' }, token);
  }
}

/** A new market offers no store type until one is enabled (ADR-0046). */
async function offerStoreTypes(marketId: string, token: string): Promise<void> {
  const types = await api<{ id: string; code: string }[]>(
    'GET',
    '/admin/store-types',
    undefined,
    token,
  );
  for (const type of types.filter((t) => ['RESTAURANT', 'GROCERY'].includes(t.code))) {
    await api('PUT', `/admin/store-types/${type.id}/markets/${marketId}`, { enabled: true }, token);
  }
}

/**
 * D-004 readiness: a market is activated only once configured. Development fixture pricing
 * (never production) and a fixture courier cash limit, then activation. Seeds that need other
 * fees add newer rule versions, which win.
 */
async function activateConfigured(marketId: string, token: string): Promise<void> {
  await offerStoreTypes(marketId, token);
  await activateYemen(token);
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
 * Platform operations as the real admin API does them (D-004, D-022): the super admin signs in
 * with MFA, then creates an active market, city, approved merchant, a GROCERY branch (TRACKED
 * stock, D-010) and an owner invitation. The one-time invitation code is what the owner receives.
 */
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
  const password = 'meadow e2e passphrase';
  const email = `customer-${randomInt(0, 1e9)}@example.test`;
  const reg = await api<{ userId: string }>('POST', '/auth/register', {
    phone: await unusedPhone(),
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

/** The link to a section of the open branch: in the sidebar, or in the tabs of a small screen. */
export const sectionLink = (page: Page, name: string): Locator =>
  page
    .getByRole('navigation', { name: /^(Branch sections|أقسام الفرع)$/ })
    .getByRole('link', { name, exact: true });

/** Fills the login form once React has hydrated (the button is disabled before). */
export async function signIn(page: Page, email: string, password: string): Promise<void> {
  await page.goto('/login');
  await expect(page.getByRole('button', { name: 'Sign in' })).toBeEnabled();
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Password').fill(password);
  await page.getByRole('button', { name: 'Sign in' }).click();
  // Signed in (or sent on to the second factor), or refused on the same page.
  await Promise.race([
    page.waitForURL((url) => url.pathname !== '/login'),
    page.getByRole('alert').waitFor(),
  ]);
  const { pathname } = new URL(page.url());
  if (pathname === '/mfa/setup') await setUpSecondFactor(page, email);
  if (pathname === '/mfa/verify') await verifySecondFactor(page, email);
}

/** Unused recovery codes of the accounts enrolled in this file (a TOTP step works only once). */
const recoveryCodes = new Map<string, string[]>();

/** A merchant owner's first sign-in (D-061a): enrol an authenticator, keep the recovery codes. */
async function setUpSecondFactor(page: Page, email: string): Promise<void> {
  await page.getByRole('button', { name: 'Start setup' }).click();
  const secret = (await page.getByTestId('mfa-secret').innerText()).trim();
  const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
  await page.getByLabel('6-digit code from the app').fill(code);
  await page.getByRole('button', { name: 'Activate' }).click();
  const shown = page.getByTestId('recovery-codes').getByRole('listitem');
  await expect(shown.first()).toBeVisible();
  recoveryCodes.set(email, await shown.allInnerTexts());
  await page.getByRole('link', { name: 'I have saved them, continue' }).click();
}

/** One of the codes kept at enrolment; each can be used once. */
export function takeRecoveryCode(email: string): string {
  const recoveryCode = recoveryCodes.get(email)?.pop();
  if (!recoveryCode) throw new Error(`No recovery code left for ${email}`);
  return recoveryCode;
}

async function verifySecondFactor(page: Page, email: string): Promise<void> {
  const recoveryCode = takeRecoveryCode(email);
  await page.getByRole('button', { name: 'Use a recovery code' }).click();
  await page.getByLabel('Recovery code').fill(recoveryCode);
  await page.getByRole('button', { name: 'Verify' }).click();
  await page.waitForURL((url) => url.pathname !== '/mfa/verify');
}

/** The same enrolment through the API, for an owner that seeding signs in. */
async function enrolSecondFactor(token: string, email: string): Promise<void> {
  const { secret } = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, token);
  const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
  const { recoveryCodes: codes } = await api<{ recoveryCodes: string[] }>(
    'POST',
    '/me/mfa/totp/activate',
    { code },
    token,
  );
  recoveryCodes.set(email, codes);
}

/** Crater, Aden: inside the service area the ordering seed creates. */
const CRATER = { lat: 12.7797, lng: 45.0367 };

export interface OrderingBranch {
  marketId: string;
  storeId: string;
  cityId: string;
  storeName: string;
  ownerEmail: string;
  /** The owner's API session, already past the second factor. */
  ownerToken: string;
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
  await enrolSecondFactor(ot, ownerEmail);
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
    ownerToken: ot,
    marketId: market.id,
    productId: product.id,
    productName,
  };
}

/** The session of each seeded order's customer (to act as them later in a journey). */
const customerTokens = new Map<string, string>();

/** The session of an order seeded by `placeOrder`, to act as its customer. */
export function customerOf(orderId: string): string {
  const token = customerTokens.get(orderId);
  if (!token) throw new Error(`No customer session for order ${orderId}`);
  return token;
}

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
  const phone = await unusedPhone();
  const reg = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password: 'meadow e2e passphrase',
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

/**
 * The branch's merchant owes the platform this much in the books (test database only): the
 * commission of store-courier cash orders, which the API suite posts for real.
 */
export async function seedStoreDebt(branch: OrderingBranch, amountMinor: number): Promise<void> {
  await withDb(async (db) => {
    await db.query('BEGIN');
    const { rows } = await db.query<{ code: string; id: string }>(
      `INSERT INTO ledger_accounts (id, code, owner_type, owner_id, currency, normal_side, market_id)
       SELECT gen_random_uuid(), v.code, v.owner_type::"LedgerOwnerType", v.owner_id, 'YER', 'DEBIT', $2
         FROM stores s, LATERAL (VALUES
           ('merchant_receivable', 'MERCHANT', s.merchant_id),
           ('platform_cash', 'PLATFORM', NULL::uuid)) AS v(code, owner_type, owner_id)
        WHERE s.id = $1
       RETURNING code, id`,
      [branch.storeId, branch.marketId],
    );
    const account = (code: string) => rows.find((r) => r.code === code)!.id;
    const tx = await db.query<{ id: string }>(
      `INSERT INTO ledger_transactions (id, kind, source_type, source_id, market_id, occurred_at)
       VALUES (gen_random_uuid(), 'e2e.seed', 'e2e', gen_random_uuid()::text, $1, now())
       RETURNING id`,
      [branch.marketId],
    );
    await db.query(
      `INSERT INTO ledger_entries (id, transaction_id, account_id, direction, amount_minor, currency)
       VALUES (gen_random_uuid(), $1, $2, 'DEBIT', $4, 'YER'),
              (gen_random_uuid(), $1, $3, 'CREDIT', $4, 'YER')`,
      [tx.rows[0]!.id, account('merchant_receivable'), account('platform_cash'), amountMinor],
    );
    await db.query('COMMIT');
  });
}

const LATER_POLICY = {
  enabled: true,
  daysAhead: 3,
  windowMinutes: 60,
  minNoticeMinutes: 120,
  answerMinutes: 30,
  minAnswerMinutes: 10,
  travelAllowanceMinutes: 30,
  cancelDeadlineMinutes: 120,
  completedOrdersForCash: 1,
  newOpenOrders: 1,
  establishedOpenOrders: 2,
  defaultOrdersPerWindow: 5,
};

/**
 * Platform staff allow orders for later: the market's policy and, for restaurants, the kind of
 * store (D-102). The store's own switch is left to the journey.
 */
export async function allowLaterOrders(branch: OrderingBranch): Promise<void> {
  const token = await adminToken();
  await api(
    'PUT',
    `/admin/policies/order.scheduled/scopes/MARKET?subjectId=${branch.marketId}`,
    { value: LATER_POLICY, reason: 'E2E orders for later', expectedRevision: 0 },
    token,
  );
  const types = await api<{ id: string; code: string }[]>(
    'GET',
    '/admin/store-types',
    undefined,
    token,
  );
  const restaurant = types.find((type) => type.code === 'RESTAURANT')!;
  await api(
    'PUT',
    `/admin/store-types/${restaurant.id}/markets/${branch.marketId}/later-orders`,
    { allowed: true },
    token,
  );
}

/**
 * A customer with a completed order behind them (D-111; completed directly in the test database)
 * places one cash order for a later window, through the real API.
 */
export async function placeLaterOrder(branch: OrderingBranch): Promise<string> {
  const earlier = await placeOrder(branch);
  await asDatabaseOwner("UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1", [
    earlier,
  ]);
  const t = customerTokens.get(earlier)!;
  const [address] = await api<{ id: string }[]>('GET', '/me/addresses', undefined, t);
  const { windows } = await api<{ windows: { startsAt: string }[] }>(
    'GET',
    `/checkout/windows?storeId=${branch.storeId}`,
    undefined,
    t,
  );
  await api(
    'POST',
    '/cart/items',
    { storeId: branch.storeId, productId: branch.productId, quantity: 1, replaceCart: true },
    t,
  );
  // Far enough ahead that the customer can still cancel after the store accepts.
  const windowStartsAt = windows.at(-1)!.startsAt;
  const quote = await api<{ quoteId: string }>(
    'POST',
    '/checkout/quote',
    { addressId: address!.id, paymentMethod: 'CASH', windowStartsAt },
    t,
  );
  const order = await api<{ id: string }>(
    'POST',
    '/orders',
    { quoteId: quote.quoteId, addressId: address!.id, paymentMethod: 'CASH' },
    t,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
  customerTokens.set(order.id, t);
  return order.id;
}

/**
 * The clock moves on a later order (test database only): the cancellation deadline has passed and
 * the store should start cooking in `startInMinutes`.
 */
export async function passCancellationDeadline(
  orderId: string,
  startInMinutes: number,
): Promise<void> {
  await asDatabaseOwner(
    `UPDATE orders
        SET window_start = now() + make_interval(mins => $2 + travel_allowance_minutes + prep_time_minutes),
            window_end = now() + make_interval(mins => $2 + travel_allowance_minutes + prep_time_minutes + 60),
            cancellation_deadline = now() - interval '1 minute'
      WHERE id = $1`,
    [orderId, startInMinutes],
  );
}

/**
 * The customer cancels. These tests run no worker, so the portal's notification is written here as
 * the worker writes it (the real delivery is covered by the API suite, later-orders.int-spec.ts).
 */
export async function customerCancels(
  orderId: string,
  storeId: string,
  email: string,
): Promise<void> {
  const t = customerTokens.get(orderId)!;
  await api('POST', `/orders/${orderId}/cancel`, {}, t, {
    'Idempotency-Key': `e2e-${randomUUID()}`,
  });
  await cancellationAlert(orderId, storeId, email, 'ORDER_CANCELLED_BY_CUSTOMER');
}

/** The portal's notification of a cancelled later order, as the worker writes it. */
export async function cancellationAlert(
  orderId: string,
  storeId: string,
  email: string,
  type: 'ORDER_CANCELLED_BY_CUSTOMER' | 'ORDER_CANCELLED_BY_SUPPORT',
): Promise<void> {
  await withDb((db) =>
    db.query(
      `INSERT INTO notifications (id, user_id, app, type, data, source_message_id)
       SELECT gen_random_uuid(), id, 'MERCHANT_WEB', $3, $1,
              gen_random_uuid()
         FROM users WHERE email = $2`,
      [JSON.stringify({ orderId, storeId }), email, type],
    ),
  );
}

/** A second member of the branch's merchant, signed up with the given role. */
export async function addMember(
  branch: OrderingBranch,
  role: 'MANAGER' | 'STAFF',
  password: string,
): Promise<string> {
  const { rows } = await withDb((db) =>
    db.query<{ merchant_id: string }>('SELECT merchant_id FROM stores WHERE id = $1', [
      branch.storeId,
    ]),
  );
  const email = `member-${randomInt(0, 1e9)}@example.test`;
  const invitation = await api<{ token: string }>(
    'POST',
    `/admin/merchants/${rows[0]!.merchant_id}/invitations`,
    { email, role, allBranches: true },
    await adminToken(),
  );
  await api('POST', '/merchant-invitations/accept', {
    token: invitation.token,
    password,
    displayName: 'Kitchen',
  });
  return email;
}

/** Work the application's database role may not do (moving an order's immutable times). */
async function asDatabaseOwner(sql: string, values: unknown[]): Promise<void> {
  const db = new pg.Client({ connectionString: apiTestEnv().MIGRATION_DATABASE_URL });
  await db.connect();
  try {
    await db.query('BEGIN');
    await db.query("SET LOCAL session_replication_role = 'replica'");
    await db.query(sql, values);
    await db.query('COMMIT');
  } finally {
    await db.end();
  }
}

/** Moves an order's reminder time into the past (test database only). */
export async function passReminderTime(orderId: string): Promise<void> {
  await withDb((db) =>
    db.query("UPDATE orders SET reminder_at = now() - interval '1 second' WHERE id = $1", [
      orderId,
    ]),
  );
}

/** Moves an order's acceptance deadline into the past (test database only). */
export async function passAcceptanceDeadline(orderId: string): Promise<void> {
  await withDb((db) =>
    db.query("UPDATE orders SET acceptance_deadline = now() - interval '1 second' WHERE id = $1", [
      orderId,
    ]),
  );
}

/**
 * A person with a verified phone and no courier profile, signed in to the customer app: whom a
 * merchant may nominate (T-DELIVERY-011).
 */
export async function verifiedPerson(
  displayName: string,
): Promise<{ userId: string; phone: string; token: string }> {
  const phone = await unusedPhone();
  const reg = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password: 'harbour e2e passphrase',
    displayName,
  });
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [reg.userId]),
  );
  return { userId: reg.userId, phone, token: reg.accessToken };
}

/** A phone no account of this (reused) test database holds: registering a taken one answers 409. */
async function unusedPhone(): Promise<string> {
  return withDb(async (db) => {
    for (;;) {
      const phone = `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
      const taken = await db.query('SELECT 1 FROM users WHERE phone = $1', [phone]);
      if (taken.rowCount === 0) return phone;
    }
  });
}

/** The reference people see for an order (ADR-0050), as stored. */
export async function orderRefOf(orderId: string): Promise<string> {
  return withDb(async (db) => {
    const res = await db.query<{ order_number: number }>(
      'SELECT order_number FROM orders WHERE id = $1',
      [orderId],
    );
    const number = res.rows[0]?.order_number;
    if (!number) throw new Error(`no order ${orderId}`);
    return `#${number}`;
  });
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
  const phone = await unusedPhone();
  const password = 'harbour e2e passphrase';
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

/**
 * A person who added their store from the customer app (T-MERCHANT-009), of a new kind that
 * requires a commercial registration, and then added an email to sign in here. Returns the kind's
 * id so the journey can retire it.
 */
export async function pendingApplicant(seededMerchantId: string) {
  const admin = await adminToken();
  const { marketId } = await api<{ marketId: string }>(
    'GET',
    `/admin/merchants/${seededMerchantId}`,
    undefined,
    admin,
  );
  const code = `E2E_PAPERS_${randomInt(0, 1e9)}`;
  const type = await api<{ id: string }>(
    'POST',
    '/admin/store-types',
    {
      code,
      name: 'Papers (e2e)',
      nameAr: 'بأوراق',
      icon: 'grocery',
      status: 'ACTIVE',
      defaultInventoryMode: 'AVAILABILITY_ONLY',
      requiredDocuments: ['COMMERCIAL_REGISTRATION'],
    },
    admin,
  );
  await api('PUT', `/admin/store-types/${type.id}/markets/${marketId}`, { enabled: true }, admin);
  const person = await verifiedPerson('Applicant Amal');
  const options = await api<{ markets: { marketId: string; cities: { id: string }[] }[] }>(
    'GET',
    '/me/merchant-application/options',
    undefined,
    person.token,
  );
  const cityId = options.markets.find((m) => m.marketId === marketId)!.cities[0]!.id;
  const name = `Applied ${code}`;
  await api(
    'POST',
    '/me/merchant-application',
    {
      marketId,
      cityId,
      storeType: code,
      name,
      addressText: 'Queen Arwa Street',
      location: CRATER,
    },
    person.token,
    { 'idempotency-key': randomUUID() },
  );
  const email = `applicant-${randomInt(0, 1e9)}@example.test`;
  await withDb((db) =>
    db.query('UPDATE users SET email = $1 WHERE id = $2', [email, person.userId]),
  );
  const retireKind = () =>
    withDb((db) => db.query("UPDATE store_types SET status = 'INACTIVE' WHERE id = $1", [type.id]));
  return { name, email, password: 'harbour e2e passphrase', retireKind };
}
