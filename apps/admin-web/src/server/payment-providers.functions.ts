import type { components } from '@dp/api-client';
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

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export type PaymentOverview = components['schemas']['PaymentOverviewDto'];
interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}
async function call<T = PaymentOverview>(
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
const credentials = z.record(z.string(), z.string().max(200)).optional();
export const paymentOverview = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/payment-providers')),
);
export const createPaymentProvider = createServerFn({ method: 'POST' })
  .validator(
    z.object({ providerKey: z.string(), mode: z.enum(['SANDBOX', 'PRODUCTION']), credentials }),
  )
  .handler(async ({ data }) =>
    call((api) => api.POST('/api/v1/admin/payment-providers', { body: data })),
  );
export const updatePaymentProvider = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      id: z.uuid(),
      enabled: z.boolean().optional(),
      credentials,
      webhookStatus: z.enum(['NOT_CONFIGURED', 'PENDING', 'HEALTHY', 'FAILING']).optional(),
      reconciliationStatus: z.enum(['NOT_CONFIGURED', 'PENDING', 'HEALTHY', 'FAILING']).optional(),
    }),
  )
  .handler(async ({ data: { id, ...body } }) =>
    call((api) =>
      api.PATCH('/api/v1/admin/payment-providers/{id}', { params: { path: { id } }, body }),
    ),
  );
export const setPaymentRoutes = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      method: z.string(),
      country: z.string().nullable(),
      marketId: z.uuid().nullable(),
      currency: z.string().nullable(),
      providerIds: z.array(z.uuid()),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => api.PUT('/api/v1/admin/payment-providers/routes', { body: data })),
  );
export const testPaymentProvider = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid() }))
  .handler(async ({ data: { id } }) =>
    call((api) =>
      api.POST('/api/v1/admin/payment-providers/{id}/test-connection', {
        params: { path: { id } },
      }),
    ),
  );
