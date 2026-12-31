import { createHmac, randomInt, randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import {
  api,
  courierApplicant,
  courierOnline,
  courierStep,
  type DeliveryBranch,
  escalate,
  merchantAction,
  placeOrder,
  seedDeliveryBranch,
  setSeedToken,
  STORE_AT,
  verifiedAccount,
  withDb,
} from './delivery-seed';
import { ADMIN_EMAIL, ADMIN_PASSWORD, API_URL } from './env';

/**
 * Seeding for the refund and payment case journeys (T-WEB-016). Orders, deliveries, cash and card
 * payments go through the real API (the card capture is a signed fake-sandbox webhook, applied by
 * the worker). Only the attempt with an unknown outcome is written directly to the test database:
 * the fake provider answers every create at once, so the API cannot produce one.
 */

/**
 * A super administrator of its own for seeding, so this file does not depend on the authenticator
 * another journey enrolled. Signs in, enrols MFA through the API, and uses that session.
 */
export async function seedingAdmin(): Promise<string> {
  const email = `refund-seed-${randomInt(0, 1e9)}@example.test`;
  await withDb(async (db) => {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Refund seeding', 'ACTIVE', now(), now()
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
  const token = login.accessToken;
  const enrolment = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, token);
  const totp = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(enrolment.secret) });
  await api('POST', '/me/mfa/totp/activate', { code: totp.generate() }, token);
  setSeedToken(token);
  return token;
}

/** A branch and one approved, online courier of its city. */
export async function seedDelivering(admin: string) {
  const branch = await seedDeliveryBranch();
  const applicant = await courierApplicant(branch.cityId);
  await api(
    'POST',
    `/admin/couriers/${applicant.userId}/approve`,
    { reason: 'Licence checked' },
    admin,
  );
  const courierToken = await courierOnline(applicant);
  return { branch, courierId: applicant.userId, courierToken };
}

export async function payableOf(orderId: string): Promise<bigint> {
  return withDb(async (db) => {
    const r = await db.query<{ payable: string }>(
      'SELECT payable_minor::text AS payable FROM orders WHERE id = $1',
      [orderId],
    );
    return BigInt(r.rows[0]!.payable);
  });
}

/**
 * The branch accepts and the courier delivers; `collected` is the cash the courier keeps. A card
 * order is handed over with the customer's delivery code, so their session is passed for it.
 */
export async function deliver(
  admin: string,
  world: Awaited<ReturnType<typeof seedDelivering>>,
  orderId: string,
  collected: bigint,
  customerToken?: string,
): Promise<void> {
  const { branch, courierId, courierToken } = world;
  await merchantAction(branch, orderId, 'accept', 'PLACED');
  const deliveryId = await escalate(orderId);
  await api(
    'POST',
    `/admin/deliveries/${deliveryId}/assign`,
    { courierId, reason: 'E2E assignment' },
    admin,
  );
  await merchantAction(branch, orderId, 'start-preparing', 'ACCEPTED');
  await merchantAction(branch, orderId, 'ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courierToken, deliveryId, step);
  }
  const code = customerToken
    ? await api<{ pin?: string }>(
        'POST',
        `/orders/${orderId}/delivery-pin`,
        undefined,
        customerToken,
      )
    : undefined;
  await api(
    'POST',
    `/courier/deliveries/${deliveryId}/delivered`,
    { collectedMinor: collected.toString(), ...(code?.pin ? { pin: code.pin } : {}) },
    courierToken,
    { 'Idempotency-Key': randomUUID() },
  );
}

/** A delivered cash order where the courier kept 99.50 YER too much and has handed it all in. */
export async function seedOverpaidCashOrder(admin: string): Promise<string> {
  const world = await seedDelivering(admin);
  const orderId = await placeOrder(world.branch);
  const collected = (await payableOf(orderId)) + 9950n;
  await deliver(admin, world, orderId, collected);
  await api(
    'POST',
    `/admin/couriers/${world.courierId}/cash/close`,
    { countedMinor: collected.toString(), expectedHeldMinor: collected.toString() },
    admin,
    { 'Idempotency-Key': randomUUID() },
  );
  return orderId;
}

interface Overview {
  providers: { id: string; providerKey: string; mode: string }[];
}

/** Card payment in this market through the fake sandbox provider; returns its webhook. */
async function enableCard(admin: string, marketId: string) {
  const secret = `refunds-e2e-${randomUUID()}`;
  const policy = async (key: string, value: object) =>
    api(
      'PUT',
      `/admin/policies/${key}/scopes/MARKET?subjectId=${marketId}`,
      { value, reason: 'E2E card payment', expectedRevision: 0 },
      admin,
    );
  await policy('payment.methods', { cashOnDelivery: true, card: true });
  await policy('payments.online_collection', {
    mode: 'CAPTURE_AT_CHECKOUT',
    paymentWindowSeconds: 900,
    expiryGraceSeconds: 60,
    maxAttemptsPerPayment: 3,
  });
  const find = async () =>
    (await api<Overview>('GET', '/admin/payment-providers', undefined, admin)).providers.find(
      (p) => p.providerKey === 'fake-sandbox' && p.mode === 'SANDBOX',
    );
  if (!(await find())) {
    await api(
      'POST',
      '/admin/payment-providers',
      { providerKey: 'fake-sandbox', mode: 'SANDBOX' },
      admin,
    );
  }
  const config = (await find())!;
  await api(
    'PATCH',
    `/admin/payment-providers/${config.id}`,
    { enabled: true, credentials: { webhookSigningSecret: secret } },
    admin,
  );
  await api(
    'PUT',
    '/admin/payment-providers/routes',
    { method: 'CARD', country: null, marketId, currency: null, providerIds: [config.id] },
    admin,
  );
  return { configId: config.id, secret };
}

/** A new customer's card order, waiting for payment. */
async function placeCardOrder(branch: DeliveryBranch) {
  const customer = await verifiedAccount('Card customer');
  const address = await api<{ id: string }>(
    'POST',
    '/me/addresses',
    {
      label: 'Home',
      region: 'Aden',
      city: 'Aden',
      district: 'Crater',
      details: 'Crater, near the old market, blue door',
      location: { lat: STORE_AT.lat + 0.0027, lng: STORE_AT.lng },
      marketId: branch.marketId,
    },
    customer.token,
  );
  await api(
    'POST',
    '/cart/items',
    { storeId: branch.storeId, productId: branch.productId, quantity: 1 },
    customer.token,
  );
  const quote = await api<{ quoteId: string }>(
    'POST',
    '/checkout/quote',
    { addressId: address.id, paymentMethod: 'ONLINE' },
    customer.token,
  );
  const order = await api<{ id: string }>(
    'POST',
    '/orders',
    { quoteId: quote.quoteId, addressId: address.id, paymentMethod: 'ONLINE' },
    customer.token,
    { 'Idempotency-Key': `e2e-${randomUUID()}` },
  );
  return { orderId: order.id, customerToken: customer.token };
}

/** The branch's own 10% offer (ADR-0048), so the order's line has a split to suggest. */
async function runStoreOffer(admin: string, branch: DeliveryBranch): Promise<void> {
  await api(
    'PUT',
    `/admin/policies/promotions.limits/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: { maxOfferRateBps: 5000, maxOfferDays: 30 },
      reason: 'E2E offer limits',
      expectedRevision: 0,
    },
    admin,
  );
  const offers = `/merchant/stores/${branch.storeId}/offers`;
  const offer = await api<{ id: string; version: number }>(
    'POST',
    offers,
    {
      name: 'Lunch offer',
      discountType: 'PERCENTAGE',
      rateBps: 1000,
      startsAt: new Date(Date.now() - 3_600_000).toISOString(),
      endsAt: new Date(Date.now() + 86_400_000).toISOString(),
    },
    branch.ownerToken,
  );
  await api(
    'POST',
    `${offers}/${offer.id}/activate`,
    { expectedVersion: offer.version },
    branch.ownerToken,
  );
}

/** A card order paid (by signed webhook) and delivered: a manual refund may be proposed. */
export async function seedCompletedCardOrder(admin: string): Promise<string> {
  const world = await seedDelivering(admin);
  await runStoreOffer(admin, world.branch);
  const webhook = await enableCard(admin, world.branch.marketId);
  const { orderId, customerToken } = await placeCardOrder(world.branch);
  // The sandbox answers at once without a captured amount, so the response is "uncertain".
  await fetch(`${API_URL}/api/v1/orders/${orderId}/payment/checkout-session`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${customerToken}`,
      'Idempotency-Key': `e2e-${randomUUID()}`,
    },
  });
  const attempt = await withDb(async (db) => {
    const r = await db.query<{
      id: string;
      payment_id: string;
      market_id: string;
      amount: string;
      currency: string;
    }>(
      `SELECT id, payment_id, market_id, amount_minor::text AS amount, currency
         FROM payment_attempts WHERE order_id = $1`,
      [orderId],
    );
    return r.rows[0]!;
  });
  const event = JSON.stringify({
    id: `evt-${randomUUID()}`,
    type: 'payment.captured',
    livemode: false,
    created: Math.floor(Date.now() / 1000),
    data: {
      payment_ref: `fake:${attempt.id}`,
      amount_minor: attempt.amount,
      currency: attempt.currency,
      attempt_id: attempt.id,
      payment_id: attempt.payment_id,
      order_id: orderId,
      market_id: attempt.market_id,
    },
  });
  const t = Math.floor(Date.now() / 1000);
  const signature = createHmac('sha256', webhook.secret).update(`${t}.${event}`).digest('hex');
  const res = await fetch(`${API_URL}/api/v1/payments/webhooks/fake-sandbox/${webhook.configId}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'x-fake-signature': `t=${t},v1=${signature}` },
    body: event,
  });
  if (!res.ok) throw new Error(`webhook → ${res.status}`);
  await waitForOrder(orderId, 'PLACED');
  await deliver(admin, world, orderId, 0n, customerToken);
  return orderId;
}

async function waitForOrder(orderId: string, status: string): Promise<void> {
  let seen = '';
  for (let i = 0; i < 120; i += 1) {
    seen = await withDb(async (db) => {
      const r = await db.query<{ status: string }>(
        'SELECT status::text AS status FROM orders WHERE id = $1',
        [orderId],
      );
      return r.rows[0]?.status ?? '';
    });
    if (seen === status) return;
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`order ${orderId} stayed ${seen}: is the worker running the payment events?`);
}

/**
 * An escalated case whose card attempt the provider never named: the create's outcome is unknown,
 * the attempt is far too old for the create to be replayed, and five earlier checks, hours apart,
 * found nothing (the rules of ADR-0036 §7.4).
 */
export async function seedUnknownAttemptCase(admin: string) {
  const branch = await seedDeliveryBranch();
  const webhook = await enableCard(admin, branch.marketId);
  const { orderId } = await placeCardOrder(branch);
  const caseId = randomUUID();
  await withDb(async (db) => {
    await db.query('BEGIN');
    const payment = (
      await db.query<{ id: string }>(
        `SELECT id FROM payments WHERE order_id = $1 AND method = 'ONLINE'`,
        [orderId],
      )
    ).rows[0]!.id;
    const attemptId = randomUUID();
    await db.query(
      `INSERT INTO payment_attempts
         (id, payment_id, order_id, market_id, sequence, currency, amount_minor,
          provider_config_id, provider_key, provider_mode, idempotency_key, status, created_at,
          updated_at)
       SELECT $1::uuid, p.id, p.order_id, p.market_id, 1, p.currency, p.expected_minor,
              $3::uuid, 'fake-sandbox', 'SANDBOX', 'payment-attempt:' || $1::text, 'CREATED',
              now() - interval '30 days', now()
         FROM payments p WHERE p.id = $2::uuid`,
      [attemptId, payment, webhook.configId],
    );
    await db.query(
      `UPDATE payment_attempts SET status = 'UNKNOWN', version = version + 1 WHERE id = $1`,
      [attemptId],
    );
    const hour = 3_600_000;
    const evidence = [10, 8, 6, 4, 2].map((ago) => ({
      type: 'CHECK',
      source: 'JOB',
      result: 'NOT_FOUND',
      at: new Date(Date.now() - ago * hour).toISOString(),
    }));
    await db.query(
      `INSERT INTO payment_reconciliation_cases
         (id, kind, subject_type, subject_id, payment_id, provider_config_id, status,
          check_count, next_check_at, first_seen_at, escalated_at, evidence, updated_at)
       VALUES ($1, 'ATTEMPT_CREATE_UNKNOWN', 'ATTEMPT', $2, $3, $4, 'ESCALATED', 5,
               now() + interval '1 day', now() - interval '30 days', now(), $5::jsonb, now())`,
      [caseId, attemptId, payment, webhook.configId, JSON.stringify(evidence)],
    );
    await db.query('COMMIT');
  });
  return { caseId, orderId, marketId: branch.marketId };
}
