import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/**
 * The order monitor and staff cancellation (T-WEB-003, T-ORDER-005, D-007). The API enforces
 * `orders.read` / `orders.cancel`, the cancellation rules, locking and auditing; the BFF only
 * forwards the session, and the Idempotency-Key the page generated for one cancel form (a retry
 * of that click reuses it).
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}

async function call<T>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<ApiResponse<T>>,
): Promise<Result<T>> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, value: res.data.data };
    });
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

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

export const STAFF_CANCEL_REASONS = [
  'CUSTOMER_ASKED_SUPPORT',
  'STORE_CANNOT_FULFIL',
  'NO_COURIER_AVAILABLE',
  'DUPLICATE_ORDER',
  'SUSPECTED_FRAUD',
  'OTHER',
] as const;

/** POST, so that the phone number or name staff search for never enters a URL (ASVS 14.2.1). */
export const listOrders = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      status: z.enum(ORDER_STATUSES).optional(),
      q: z.string().trim().max(64).optional(),
      cursor: z.uuid().optional(),
      later: z.boolean().optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/orders', {
        params: {
          query: {
            ...(data.status ? { status: data.status } : {}),
            ...(data.q ? { q: data.q } : {}),
            ...(data.cursor ? { cursor: data.cursor } : {}),
            ...(data.later ? { later: 'true' as const } : {}),
          },
        },
      }),
    ),
  );

/** Orders whose store has not answered, overdue reminders first (T-ORDER-016). */
export const listWaitingOrders = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/orders/awaiting-answer')),
);

/** Open orders past the arrival time their customer was shown, the most late first (D-175). */
export const listLateOrders = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/orders/late')),
);

/** Open later orders that are going wrong (D-108, D-116). */
export const listLaterAttention = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/orders/later-attention')),
);

export const getOrder = createServerFn({ method: 'GET' })
  .validator(z.object({ orderId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/orders/{orderId}', {
        params: { path: { orderId: data.orderId } },
      }),
    ),
  );

export const cancelOrder = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      orderId: z.uuid(),
      idempotencyKey: z.string().min(8).max(128),
      reasonCode: z.enum(STAFF_CANCEL_REASONS),
      note: z.string().trim().min(3).max(1000),
      inventory: z.enum(['RELEASE', 'WRITE_OFF']),
      expectedStatus: z.enum(ORDER_STATUSES),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/orders/{orderId}/cancel', {
        params: {
          path: { orderId: data.orderId },
          header: { 'Idempotency-Key': data.idempotencyKey },
        },
        body: {
          reasonCode: data.reasonCode,
          note: data.note,
          inventory: data.inventory,
          expectedStatus: data.expectedStatus,
        },
      }),
    ),
  );
