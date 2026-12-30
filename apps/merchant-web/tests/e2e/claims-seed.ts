import { randomInt, randomUUID } from 'node:crypto';
import * as OTPAuth from 'otpauth';
import pg from 'pg';
import { adminToken, api } from './admin-session';
import { ADMIN_EMAIL, ADMIN_PASSWORD, apiTestEnv } from './env';
import {
  adminAssign,
  courierStep,
  customerOf,
  onlineCourier,
  type OrderingBranch,
  placeOrder,
  seedOrderingBranch,
  startSearch,
} from './helpers';

/**
 * A claim for a missing item (T-PAYMENT-009), made as the apps make it, on a delivered cash order
 * of 2 × 1,500.00 + 500.00 delivery, commission 10%; one unit is reported. No worker runs here.
 */

// A 1x1 PNG.
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

async function uploadPhoto(token: string): Promise<string> {
  const ticket = await api<{ fileId: string; uploadUrl: string; headers: Record<string, string> }>(
    'POST',
    '/files/uploads',
    { purpose: 'ITEM_CLAIM_PHOTO', contentType: 'image/png', sizeBytes: PHOTO.byteLength },
    token,
  );
  const put = await fetch(ticket.uploadUrl, {
    method: 'PUT',
    headers: ticket.headers,
    body: new Uint8Array(PHOTO),
  });
  if (!put.ok) throw new Error(`upload → ${put.status}`);
  await api('POST', `/files/${ticket.fileId}/complete`, {}, token);
  return ticket.fileId;
}

async function payableOf(orderId: string): Promise<string> {
  const db = new pg.Client({ connectionString: apiTestEnv().DATABASE_URL });
  await db.connect();
  try {
    const r = await db.query<{ payable: string }>(
      'SELECT payable_minor::text AS payable FROM orders WHERE id = $1',
      [orderId],
    );
    return r.rows[0]!.payable;
  } finally {
    await db.end();
  }
}

/** A second finance person of the platform, with the authenticator their role requires. */
async function financePerson(): Promise<string> {
  const email = `claim-finance-${randomInt(0, 1e9)}@example.test`;
  const db = new pg.Client({ connectionString: apiTestEnv().DATABASE_URL });
  await db.connect();
  try {
    const created = await db.query<{ id: string }>(
      `INSERT INTO users (id, email, password_hash, display_name, status, email_verified_at, updated_at)
       SELECT gen_random_uuid(), $1, password_hash, 'Claim finance', 'ACTIVE', now(), now()
         FROM users WHERE email = $2 RETURNING id`,
      [email, ADMIN_EMAIL],
    );
    await db.query(`INSERT INTO user_roles (user_id, role) VALUES ($1, 'FINANCE')`, [
      created.rows[0]!.id,
    ]);
  } finally {
    await db.end();
  }
  const { accessToken } = await api<{ accessToken: string }>('POST', '/auth/login', {
    identifier: email,
    password: ADMIN_PASSWORD,
    clientType: 'ADMIN_WEB',
  });
  const { secret } = await api<{ secret: string }>('POST', '/me/mfa/totp/enroll', {}, accessToken);
  const code = new OTPAuth.TOTP({ secret: OTPAuth.Secret.fromBase32(secret) }).generate();
  await api('POST', '/me/mfa/totp/activate', { code }, accessToken);
  return accessToken;
}

export async function seedClaim(ownerPassword: string) {
  const branch: OrderingBranch = await seedOrderingBranch(ownerPassword);
  const admin = await adminToken();
  await api(
    'PUT',
    `/admin/policies/orders.item_claims/scopes/MARKET?subjectId=${branch.marketId}`,
    {
      value: { enabled: true, foodWindowHours: 24, otherWindowHours: 72, answerWindowHours: 12 },
      reason: 'E2E item claims',
      expectedRevision: 0,
    },
    admin,
  );
  const orderId = await placeOrder(branch, { quantity: 2 });
  const courier = await onlineCourier(branch);
  const move = (action: string, expectedStatus: string) =>
    api('POST', `/merchant/orders/${orderId}/${action}`, { expectedStatus }, branch.ownerToken, {
      'Idempotency-Key': randomUUID(),
    });
  await move('accept', 'PLACED');
  const deliveryId = await startSearch(orderId);
  await adminAssign(deliveryId, courier.userId);
  await move('start-preparing', 'ACCEPTED');
  await move('ready', 'PREPARING');
  for (const step of ['arrived', 'picked-up', 'departed'] as const) {
    await courierStep(courier.token, deliveryId, step);
  }
  const customer = customerOf(orderId);
  const payable = await payableOf(orderId);
  await courierStep(courier.token, deliveryId, 'delivered', { collectedMinor: payable });
  await api(
    'POST',
    `/admin/couriers/${courier.userId}/cash/close`,
    { countedMinor: payable, expectedHeldMinor: payable },
    admin,
    { 'Idempotency-Key': randomUUID() },
  );

  const offered = await api<{ items: { orderItemId: string }[] }>(
    'GET',
    `/orders/${orderId}/claims`,
    undefined,
    customer,
  );
  const claim = await api<{ id: string }>(
    'POST',
    `/orders/${orderId}/claims`,
    {
      kind: 'MISSING',
      note: 'One wrap was not in the bag',
      photoFileId: await uploadPhoto(customer),
      items: [{ orderItemId: offered.items[0]!.orderItemId, quantity: 1 }],
    },
    customer,
    { 'Idempotency-Key': randomUUID() },
  );
  const mine = `/orders/${orderId}/claims/${claim.id}`;
  const propose = (result: string) =>
    api<{ proposals: { id: string }[] }>(
      'POST',
      `/admin/claims/${claim.id}/proposals`,
      { result, note: 'The photo shows one wrap' },
      admin,
      { 'Idempotency-Key': randomUUID() },
    );
  return {
    branch,
    claimId: claim.id,
    propose,
    courierAnswers: () =>
      api('POST', `/courier/claims/${claim.id}/answer`, { response: 'UNSURE' }, courier.token),
    /** One person proposes, another approves. */
    decide: async (result: string) => {
      const { proposals } = await propose(result);
      await api(
        'POST',
        `/admin/claim-proposals/${proposals[0]!.id}/approve`,
        {},
        await financePerson(),
        { 'Idempotency-Key': randomUUID() },
      );
    },
    customerAccepts: () => api('POST', `${mine}/replacement-response`, { accept: true }, customer),
    customerReceives: () =>
      api('POST', `${mine}/replacement-received`, { received: true }, customer),
  };
}
