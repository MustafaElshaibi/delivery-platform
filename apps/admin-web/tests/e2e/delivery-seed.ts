import * as OTPAuth from 'otpauth';
import { randomInt, randomUUID } from 'node:crypto';
import pg from 'pg';
import { API_URL, apiTestEnv } from './env';

/**
 * Seeding for the delivery journey through the real API: the super administrator's API session
 * prepares the market, branch, customer order and courier. The screens under test are driven
 * through the browser only.
 */

export async function api<T>(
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

/** D-004 hierarchy: Yemen is seeded INACTIVE; activate it once and create a region for this run. */
/**
 * D-004 readiness: a market is activated only once configured. Development fixture pricing
 * (never production) and a fixture courier cash limit, then activation. Seeds that need other
 * fees add newer rule versions, which win.
 */
async function activateConfigured(marketId: string, token: string): Promise<void> {
  await offerStoreTypes(marketId, token);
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

export async function withDb<T>(fn: (db: pg.Client) => Promise<T>): Promise<T> {
  const db = new pg.Client({ connectionString: apiTestEnv().DATABASE_URL });
  await db.connect();
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

/** A phone no account of this (reused) test database holds: registering a taken one answers 409. */
export async function unusedPhone(): Promise<string> {
  return withDb(async (db) => {
    for (;;) {
      const phone = `+96777${String(randomInt(0, 10_000_000)).padStart(7, '0')}`;
      const taken = await db.query('SELECT 1 FROM users WHERE phone = $1', [phone]);
      if (taken.rowCount === 0) return phone;
    }
  });
}

/**
 * A super administrator's API session for seeding: password sign-in, then the TOTP code the
 * caller provides (the bootstrap CLI creates only one super administrator per run, whose
 * authenticator the first journey enrols).
 */
export async function adminApiToken(
  email: string,
  password: string,
  code: string,
): Promise<string> {
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password,
    clientType: 'ADMIN_WEB',
  });
  // Verification marks this session as MFA-satisfied on the server; the token stays the same.
  await api('POST', '/auth/mfa/verify', { code }, login.accessToken);
  return login.accessToken;
}

let seedTokenValue: string | undefined;

/** Sets the administrator session the seeding helpers use (see adminApiToken). */
export function setSeedToken(token: string): void {
  seedTokenValue = token;
}

function seedToken(): Promise<string> {
  if (!seedTokenValue) throw new Error('call setSeedToken() first');
  return Promise.resolve(seedTokenValue);
}

/** Crater, Aden: the branch and the customer (about 300 m apart). */
export const STORE_AT = { lat: 12.7797, lng: 45.0367 };
const CUSTOMER_AT = { lat: 12.7824, lng: 45.0367 };

export interface DeliveryBranch {
  marketId: string;
  marketLabel: string;
  merchantId: string;
  storeId: string;
  storeName: string;
  cityId: string;
  ownerToken: string;
  productId: string;
}

/**
 * An open restaurant (or another store type) with platform delivery: active market and service area, development
 * fixture pricing (never used in production), approved merchant, ACTIVE branch open all week,
 * one product, and the owner's merchant-web token.
 */
export async function seedDeliveryBranch(
  kind: 'RESTAURANT' | 'GROCERY' = 'RESTAURANT',
): Promise<DeliveryBranch> {
  const token = await seedToken();
  const code = `dl-${randomInt(0, 1e9)}`;
  const market = await api<{ id: string }>(
    'POST',
    '/admin/geo/markets',
    {
      code,
      name: 'Aden (delivery e2e)',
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
  const storeName = `Grill ${code}`;
  const store = await api<{ id: string }>(
    'POST',
    `/admin/merchants/${merchant.id}/stores`,
    {
      name: storeName,
      kind,
      cityId: city.id,
      addressText: 'Queen Arwa Street, near the post office',
      location: STORE_AT,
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
  const ownerEmail = `delivery-owner-${randomInt(0, 1e9)}@example.test`;
  const ownerPassword = 'lantern e2e passphrase 2';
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
  // A merchant owner needs a second factor before using owner rights (D-061a).
  const { secret } = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, ot);
  const ownerCode = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
  await api('POST', '/me/mfa/totp/activate', { code: ownerCode }, ot);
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
  const product = await api<{ id: string }>(
    'POST',
    `/merchant/stores/${store.id}/products`,
    { categoryId: category.id, name: 'Falafel wrap', priceMinor: '150000' },
    ot,
  );
  return {
    merchantId: merchant.id,
    marketLabel: `Aden (delivery e2e) (${code}, YER)`,
    storeId: store.id,
    storeName,
    cityId: city.id,
    marketId: market.id,
    ownerToken: ot,
    productId: product.id,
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

/** The session of an order seeded by `placeOrder`, to act as its customer. */
export function customerOf(orderId: string): string {
  const token = customerTokens.get(orderId);
  if (!token) throw new Error(`No customer session for order ${orderId}`);
  return token;
}

/** Uploads a finished picture as the holder of `token`; returns its file id. */
export async function uploadPicture(
  purpose: 'STORE_LOGO' | 'STORE_COVER' | 'PRODUCT_IMAGE' | 'ITEM_CLAIM_PHOTO',
  bytes: Buffer,
  token: string,
): Promise<string> {
  const ticket = await api<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>(
    'POST',
    '/files/uploads',
    { purpose, contentType: 'image/png', sizeBytes: bytes.byteLength },
    token,
  );
  const put = await fetch(ticket.uploadUrl, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(bytes),
  });
  if (!put.ok) throw new Error(`upload → ${put.status}`);
  await api('POST', `/files/${ticket.fileId}/complete`, {}, token);
  return ticket.fileId;
}

/** A new customer (phone verified in the test database) places one cash order. */
export async function placeOrder(
  branch: DeliveryBranch,
  choices: { deliveryInstructions?: string[] } = {},
  quantity = 1,
): Promise<string> {
  const customer = await verifiedAccount('Customer');
  const address = await api<{ id: string }>(
    'POST',
    '/me/addresses',
    {
      label: 'Home',
      region: 'Aden',
      city: 'Aden',
      district: 'Crater',
      details: 'Crater, near the old market, blue door',
      location: CUSTOMER_AT,
      marketId: branch.marketId,
    },
    customer.token,
  );
  await api(
    'POST',
    '/cart/items',
    { storeId: branch.storeId, productId: branch.productId, quantity },
    customer.token,
  );
  const quote = await api<{ quoteId: string }>(
    'POST',
    '/checkout/quote',
    { addressId: address.id, paymentMethod: 'CASH' },
    customer.token,
  );
  const order = await api<{ id: string }>(
    'POST',
    '/orders',
    { quoteId: quote.quoteId, addressId: address.id, paymentMethod: 'CASH', ...choices },
    customer.token,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
  customerTokens.set(order.id, customer.token);
  return order.id;
}

/** The order's customer says the courier recorded another amount (T-PAY-CASH-005). */
export async function answerCashWrong(
  orderId: string,
  recordedMinor: bigint,
  paidMinor: bigint,
): Promise<void> {
  const token = customerTokens.get(orderId);
  if (!token) throw new Error(`No customer session for order ${orderId}`);
  await api(
    'POST',
    `/orders/${orderId}/cash-answer`,
    {
      answer: 'WRONG',
      recordedMinor: recordedMinor.toString(),
      customerAmountMinor: paidMinor.toString(),
    },
    token,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
}

/** The branch moves its order along (accept, start-preparing, ready). */
export async function merchantAction(
  branch: DeliveryBranch,
  orderId: string,
  action: 'accept' | 'start-preparing' | 'ready',
  expectedStatus: string,
): Promise<void> {
  await api(
    'POST',
    `/merchant/orders/${orderId}/${action}`,
    { expectedStatus },
    branch.ownerToken,
    { 'Idempotency-Key': randomUUID() },
  );
}

export interface Applicant {
  userId: string;
  displayName: string;
  phone: string;
  password: string;
}

/** A person with a verified phone applies to be a courier in the branch's city (D-022). */
export async function courierApplicant(cityId: string): Promise<Applicant> {
  const account = await verifiedAccount(`Courier ${randomInt(0, 1e6)}`);
  await api(
    'POST',
    '/me/courier-application',
    { cityId, vehicleType: 'MOTORCYCLE' },
    account.token,
  );
  return {
    userId: account.userId,
    displayName: account.displayName,
    phone: account.phone,
    password: account.password,
  };
}

/** The approved courier signs in to the courier app and goes online next to the branch. */
export async function courierOnline(applicant: Applicant): Promise<string> {
  const login = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: applicant.phone,
    password: applicant.password,
    clientType: 'COURIER_APP',
  });
  const t = login.accessToken;
  await api('PUT', '/courier/me/availability', { available: true }, t);
  await api(
    'POST',
    '/courier/me/location',
    { lat: STORE_AT.lat + 0.001, lng: STORE_AT.lng, recordedAt: new Date().toISOString() },
    t,
  );
  return t;
}

/** One courier step on a delivery (each with its own Idempotency-Key). */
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

/**
 * The automatic search has run out (D-008): instead of waiting 5 minutes, the test database
 * starts the search if the worker has not yet, then records the escalation the worker would.
 */
export async function escalate(orderId: string): Promise<string> {
  return withDb(async (db) => {
    await db.query(
      `UPDATE deliveries SET status = 'SEARCHING', version = version + 1,
              searching_since = now(), updated_at = now()
        WHERE order_id = $1 AND status = 'PENDING'`,
      [orderId],
    );
    const res = await db.query<{ id: string }>(
      `UPDATE deliveries SET escalated_at = now(), escalation_reason = 'SEARCH_TIMEOUT'
        WHERE order_id = $1 AND status = 'SEARCHING' RETURNING id`,
      [orderId],
    );
    const id = res.rows[0]?.id;
    if (!id) throw new Error(`no searching delivery for order ${orderId}`);
    return id;
  });
}

export async function verifiedAccount(displayName: string) {
  const phone = await unusedPhone();
  const password = 'lantern e2e passphrase';
  const reg = await api<{ accessToken: string; userId: string }>('POST', '/auth/register', {
    phone,
    password,
    displayName,
  });
  await withDb((db) =>
    db.query('UPDATE users SET phone_verified_at = now() WHERE id = $1', [reg.userId]),
  );
  return { userId: reg.userId, token: reg.accessToken, phone, password, displayName };
}

/**
 * A cash order for a later window (T-ORDER-011): its customer has a completed order behind them
 * (D-111; completed directly in the test database, which needs the database owner).
 */
export async function placeLaterOrder(branch: DeliveryBranch): Promise<string> {
  const earlier = await placeOrder(branch);
  await asDatabaseOwner("UPDATE orders SET status = 'COMPLETED', closed_at = now() WHERE id = $1", [
    earlier,
  ]);
  const token = customerTokens.get(earlier)!;
  const [address] = await api<{ id: string }[]>('GET', '/me/addresses', undefined, token);
  const { windows } = await api<{ windows: { startsAt: string }[] }>(
    'GET',
    `/checkout/windows?storeId=${branch.storeId}`,
    undefined,
    token,
  );
  await api(
    'POST',
    '/cart/items',
    { storeId: branch.storeId, productId: branch.productId, quantity: 1 },
    token,
  );
  const quote = await api<{ quoteId: string }>(
    'POST',
    '/checkout/quote',
    { addressId: address!.id, paymentMethod: 'CASH', windowStartsAt: windows.at(-1)!.startsAt },
    token,
  );
  const order = await api<{ id: string }>(
    'POST',
    '/orders',
    { quoteId: quote.quoteId, addressId: address!.id, paymentMethod: 'CASH' },
    token,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
  customerTokens.set(order.id, token);
  return order.id;
}

/** The clock moves on a later order: it should have been started already (test database only). */
export async function passStartTime(orderId: string): Promise<void> {
  await asDatabaseOwner(
    `UPDATE orders
        SET window_start = now() + make_interval(mins => travel_allowance_minutes + prep_time_minutes - 5),
            window_end = now() + make_interval(mins => travel_allowance_minutes + prep_time_minutes + 55),
            cancellation_deadline = now() - interval '10 minutes'
      WHERE id = $1`,
    [orderId],
  );
}

/** The clock moves on an accepted order: its arrival time ended this long ago (D-175). */
export async function makeLate(orderId: string, minutesLate: number): Promise<void> {
  await asDatabaseOwner(
    `UPDATE order_status_history h
        SET created_at = now() - make_interval(mins => o.arrival_to_minutes + $2)
       FROM orders o
      WHERE o.id = h.order_id AND h.order_id = $1 AND h.to_status = 'ACCEPTED'`,
    [orderId, minutesLate],
  );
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
