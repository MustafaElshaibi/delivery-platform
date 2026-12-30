import { randomUUID } from 'node:crypto';
import { api, customerOf, placeOrder, uploadPicture } from './delivery-seed';
import { deliver, payableOf, seedDelivering } from './refunds-seed';

/**
 * A claim for a missing item (T-PAYMENT-009), made as the apps make it: a delivered cash order
 * whose cash is in the books, the market's claims switched on, a photo in private storage.
 * The order: 2 × 1,500.00 + 500.00 delivery, commission 10%; one unit is reported.
 */

// A 1x1 PNG.
const PHOTO = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==',
  'base64',
);

export async function seedClaim(admin: string) {
  const world = await seedDelivering(admin);
  await api(
    'PUT',
    `/admin/policies/orders.item_claims/scopes/MARKET?subjectId=${world.branch.marketId}`,
    {
      value: { enabled: true, foodWindowHours: 24, otherWindowHours: 72, answerWindowHours: 12 },
      reason: 'E2E item claims',
      expectedRevision: 0,
    },
    admin,
  );
  const orderId = await placeOrder(world.branch, {}, 2);
  const collected = await payableOf(orderId);
  await deliver(admin, world, orderId, collected);
  await api(
    'POST',
    `/admin/couriers/${world.courierId}/cash/close`,
    { countedMinor: collected.toString(), expectedHeldMinor: collected.toString() },
    admin,
    { 'Idempotency-Key': randomUUID() },
  );
  const customer = customerOf(orderId);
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
      photoFileId: await uploadPicture('ITEM_CLAIM_PHOTO', PHOTO, customer),
      items: [{ orderItemId: offered.items[0]!.orderItemId, quantity: 1 }],
    },
    customer,
    { 'Idempotency-Key': randomUUID() },
  );

  const store = `/merchant/stores/${world.branch.storeId}/claims/${claim.id}`;
  const mine = `/orders/${orderId}/claims/${claim.id}`;
  return {
    orderId,
    claimId: claim.id,
    storeAnswers: () =>
      api('POST', `${store}/answer`, { response: 'AGREE' }, world.branch.ownerToken),
    courierAnswers: () =>
      api(
        'POST',
        `/courier/claims/${claim.id}/answer`,
        { response: 'UNSURE', note: 'The bag was sealed' },
        world.courierToken,
      ),
    storeOffersReplacement: () =>
      api('POST', `${store}/replacement`, { note: 'Within the hour' }, world.branch.ownerToken),
    customerAccepts: () => api('POST', `${mine}/replacement-response`, { accept: true }, customer),
    customerReceives: () =>
      api('POST', `${mine}/replacement-received`, { received: true }, customer),
  };
}
