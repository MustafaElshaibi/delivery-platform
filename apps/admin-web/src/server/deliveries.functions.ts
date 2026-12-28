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
 * Couriers, dispatch and failed deliveries for platform staff (T-WEB-013). The API enforces
 * `couriers.manage` / `deliveries.manage`, eligibility, transitions and auditing; the BFF only
 * forwards the session and returns `{ ok, value }` or the API's error code.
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

const COURIER_STATUSES = ['APPLIED', 'APPROVED', 'REJECTED', 'SUSPENDED'] as const;

export const listCouriers = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      status: z.enum(COURIER_STATUSES).optional(),
      kind: z.enum(['PLATFORM', 'MERCHANT']).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/couriers', {
        params: {
          query: {
            ...(data.status ? { status: data.status } : {}),
            ...(data.kind ? { kind: data.kind } : {}),
          },
        },
      }),
    ),
  );

/** T-DELIVERY-015: the customer's and courier's messages; the API audits each reading. */
export const listDeliveryMessages = createServerFn({ method: 'GET' })
  .validator(z.object({ deliveryId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/deliveries/{deliveryId}/messages', {
        params: { path: { deliveryId: data.deliveryId } },
      }),
    ),
  );

/** D-014: stop waiting for a store courier and offer the delivery to platform couriers. */
export const moveToPlatformLeg = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      deliveryId: z.uuid(),
      reason: z.string().trim().min(3).max(300),
      expectedVersion: z.number().int().min(0),
    }),
  )
  .handler(async ({ data: { deliveryId, ...body } }) =>
    call((api) =>
      api.POST('/api/v1/admin/deliveries/{deliveryId}/platform-leg', {
        params: { path: { deliveryId } },
        body,
      }),
    ),
  );

export const decideCourier = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      courierId: z.uuid(),
      decision: z.enum(['approve', 'reject', 'suspend', 'reinstate']),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => {
      const options = {
        params: { path: { courierId: data.courierId } },
        body: { reason: data.reason },
      };
      switch (data.decision) {
        case 'approve':
          return api.POST('/api/v1/admin/couriers/{courierId}/approve', options);
        case 'reject':
          return api.POST('/api/v1/admin/couriers/{courierId}/reject', options);
        case 'suspend':
          return api.POST('/api/v1/admin/couriers/{courierId}/suspend', options);
        case 'reinstate':
          return api.POST('/api/v1/admin/couriers/{courierId}/reinstate', options);
      }
    }),
  );

export const listEscalated = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/deliveries/escalated')),
);

export const assignableCouriers = createServerFn({ method: 'GET' })
  .validator(z.object({ deliveryId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/deliveries/{deliveryId}/assignable-couriers', {
        params: { path: { deliveryId: data.deliveryId } },
      }),
    ),
  );

export const assignDelivery = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      deliveryId: z.uuid(),
      courierId: z.uuid(),
      reason: z.string().trim().min(3).max(300),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/deliveries/{deliveryId}/assign', {
        params: { path: { deliveryId: data.deliveryId } },
        body: { courierId: data.courierId, reason: data.reason },
      }),
    ),
  );

/** D-025: handovers waiting for the customer's code (never the code itself). */
export const listPendingHandovers = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/deliveries/handover-pending')),
);

/** Support fallback: confirm a handover after verifying the customer (audited by the API). */
export const confirmHandover = createServerFn({ method: 'POST' })
  .validator(z.object({ deliveryId: z.uuid(), reason: z.string().trim().min(3).max(300) }))
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/deliveries/{deliveryId}/handover-confirmation', {
        params: { path: { deliveryId: data.deliveryId } },
        body: { reason: data.reason },
      }),
    ),
  );

export const listIncidents = createServerFn({ method: 'GET' })
  .validator(z.object({ status: z.enum(['OPEN', 'RESOLVED']).optional() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/delivery-incidents', {
        params: { query: data.status ? { status: data.status } : {} },
      }),
    ),
  );

export const resolveIncident = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      incidentId: z.uuid(),
      resolution: z.enum(['RETURNED_TO_STORE', 'DISPOSED', 'LOST', 'DELIVERED_LATER_BY_SUPPORT']),
      collectedMinor: z
        .string()
        .regex(/^[0-9]{1,15}$/)
        .optional(),
      responsibleParty: z.enum(['CUSTOMER', 'COURIER', 'MERCHANT', 'PLATFORM', 'UNDETERMINED']),
      note: z.string().trim().min(3).max(1000),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/delivery-incidents/{incidentId}/resolve', {
        params: { path: { incidentId: data.incidentId } },
        body: {
          resolution: data.resolution,
          responsibleParty: data.responsibleParty,
          note: data.note,
          ...(data.collectedMinor === undefined ? {} : { collectedMinor: data.collectedMinor }),
        },
      }),
    ),
  );

/** T-DELIVERY-007: move a picked-up delivery to another courier (audited by the API). */
export const reassignDelivery = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      deliveryId: z.uuid(),
      courierId: z.uuid(),
      expectedAssignmentId: z.uuid(),
      reason: z.string().trim().min(3).max(300),
      evidence: z.string().trim().min(3).max(1000),
    }),
  )
  .handler(async ({ data: { deliveryId, ...body } }) =>
    call((api) =>
      api.POST('/api/v1/admin/deliveries/{deliveryId}/reassign', {
        params: { path: { deliveryId } },
        body,
      }),
    ),
  );

export const custodyTransfers = createServerFn({ method: 'GET' })
  .validator(z.object({ deliveryId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/deliveries/{deliveryId}/custody-transfers', {
        params: { path: { deliveryId: data.deliveryId } },
      }),
    ),
  );
