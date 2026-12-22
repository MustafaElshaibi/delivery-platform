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
 * The courier and customer directories (T-WEB-006). The API enforces the permissions, masks
 * contact details in lists and audits profile views. Searches are POSTed to the BFF so a typed
 * phone number or email never appears in a browser-visible URL.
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

const yesNo = z.enum(['true', 'false']).optional();
const q = z.string().trim().max(64).optional();

export const searchCouriers = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      q,
      marketId: z.uuid().optional(),
      cityId: z.uuid().optional(),
      status: z.enum(['APPLIED', 'APPROVED', 'SUSPENDED', 'REJECTED']).optional(),
      kind: z.enum(['PLATFORM', 'MERCHANT']).optional(),
      online: yesNo,
      suspended: yesNo,
      cashOverLimit: yesNo,
      cursor: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/directory/couriers', { params: { query: data } })),
  );

export const courierOptions = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/directory/couriers/options')),
);

export const courierProfile = createServerFn({ method: 'GET' })
  .validator(z.object({ courierId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/directory/couriers/{courierId}', { params: { path: data } }),
    ),
  );

export const searchCustomers = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      q,
      marketId: z.uuid().optional(),
      phoneVerified: yesNo,
      cashBlocked: yesNo,
      suspended: yesNo,
      cursor: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/directory/customers', { params: { query: data } })),
  );

export const customerOptions = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/directory/customers/options')),
);

export const customerProfile = createServerFn({ method: 'GET' })
  .validator(z.object({ customerId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/directory/customers/{customerId}', { params: { path: data } }),
    ),
  );
