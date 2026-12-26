import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * Branch order handling (T-WEB-002) on the merchant order API. The API checks the member's
 * `orders.handle` capability in the order's branch and every state rule; the BFF forwards the
 * session and the Idempotency-Key the page generated for this click (a retry reuses it).
 */

export const ORDER_STATUSES = [
  'AWAITING_PAYMENT',
  'PLACED',
  'ACCEPTED',
  'PREPARING',
  'READY',
  'COMPLETED',
  'REJECTED',
  'EXPIRED',
  'CANCELLED',
  'FULFILLMENT_FAILED',
] as const;

export const REJECT_REASONS = [
  'OUT_OF_STOCK',
  'TOO_BUSY',
  'CLOSING',
  'CANNOT_PREPARE',
  'OTHER',
] as const;

/**
 * The web server's clock with a result, so that "may the store start yet" never depends on the
 * clock of the device that shows the board.
 */
const stamped = <T>(result: T) => ({ ...result, serverNow: Date.now() });

export const listOrders = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }) =>
    stamped(
      await callApi((api) =>
        api.GET('/api/v1/merchant/orders', { params: { query: { storeId: data.storeId } } }),
      ),
    ),
  );

/** Orders waiting for an answer in every branch where the member may answer (T-ORDER-016). */
export const listWaitingOrders = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/merchant/orders/waiting')),
);

/** Accepted later orders due to start now or soon, in every branch of the member (D-116). */
export const listOrdersToStart = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/merchant/orders/to-start')),
);

/** Later orders a customer cancelled after acceptance, not yet dismissed (D-134). */
export const listCancelledAlerts = createServerFn({ method: 'GET' }).handler(async () =>
  callApi((api) => api.GET('/api/v1/merchant/orders/cancelled-alerts')),
);

/** Dismissing an alert marks its notification read. */
export const dismissAlert = createServerFn({ method: 'POST' })
  .validator(z.object({ notificationId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/me/notifications/{notificationId}/read', {
        params: { path: { notificationId: data.notificationId } },
      }),
    ),
  );

/** Open later orders a closure of this period would hit; without a period, all of them (D-108). */
export const listAffectedOrders = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      storeId: z.uuid(),
      period: z
        .object({
          startsAt: z.iso.datetime({ offset: true }),
          endsAt: z.iso.datetime({ offset: true }),
        })
        .optional(),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/orders/affected', {
        params: { query: { storeId: data.storeId, ...data.period } },
      }),
    ),
  );

export const getOrder = createServerFn({ method: 'GET' })
  .validator(z.object({ orderId: z.uuid() }))
  .handler(async ({ data }) =>
    stamped(
      await callApi((api) =>
        api.GET('/api/v1/merchant/orders/{orderId}', {
          params: { path: { orderId: data.orderId } },
        }),
      ),
    ),
  );

export const getReceipt = createServerFn({ method: 'GET' })
  .validator(z.object({ orderId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/orders/{orderId}/receipt', {
        params: { path: { orderId: data.orderId } },
      }),
    ),
  );

const action = z.object({
  orderId: z.uuid(),
  idempotencyKey: z.uuid(),
  expectedStatus: z.enum(ORDER_STATUSES),
});

export const orderAction = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('action', [
      action.extend({ action: z.literal('accept') }),
      action.extend({ action: z.literal('start-preparing') }),
      action.extend({ action: z.literal('ready') }),
      action.extend({
        action: z.literal('reject'),
        reasonCode: z.enum(REJECT_REASONS),
        note: z.string().trim().max(300).optional(),
      }),
    ]),
  )
  .handler(async ({ data }) =>
    callApi((api) => {
      const params = {
        path: { orderId: data.orderId },
        header: { 'Idempotency-Key': data.idempotencyKey },
      };
      const base = { expectedStatus: data.expectedStatus };
      switch (data.action) {
        case 'accept':
          return api.POST('/api/v1/merchant/orders/{orderId}/accept', { params, body: base });
        case 'start-preparing':
          return api.POST('/api/v1/merchant/orders/{orderId}/start-preparing', {
            params,
            body: base,
          });
        case 'ready':
          return api.POST('/api/v1/merchant/orders/{orderId}/ready', { params, body: base });
        case 'reject':
          return api.POST('/api/v1/merchant/orders/{orderId}/reject', {
            params,
            body: {
              ...base,
              reasonCode: data.reasonCode,
              ...(data.note ? { note: data.note } : {}),
            },
          });
      }
    }),
  );

export const markItemsUnavailable = createServerFn({ method: 'POST' })
  .validator(
    action.extend({
      items: z
        .array(
          z.object({ orderItemId: z.uuid(), unavailableQuantity: z.number().int().positive() }),
        )
        .min(1),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/orders/{orderId}/unavailable-items', {
        params: {
          path: { orderId: data.orderId },
          header: { 'Idempotency-Key': data.idempotencyKey },
        },
        body: { expectedStatus: data.expectedStatus, items: data.items },
      }),
    ),
  );

/** The goods of a failed delivery are back in the branch (D-009). Repeating it changes nothing. */
export const confirmReturn = createServerFn({ method: 'POST' })
  .validator(z.object({ orderId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/orders/{orderId}/confirm-return', {
        params: { path: { orderId: data.orderId } },
      }),
    ),
  );
