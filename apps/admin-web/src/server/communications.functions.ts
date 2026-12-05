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

/**
 * SMS and email providers (D-019). The API checks `communications.manage`, encrypts credentials
 * and never returns them; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export type CommunicationsOverview = components['schemas']['CommunicationsOverviewDto'];

interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}

async function call(
  request: (
    api: Parameters<Parameters<typeof withApi>[0]>[0],
  ) => Promise<ApiResponse<CommunicationsOverview>>,
): Promise<Result<CommunicationsOverview>> {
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

export const communicationsOverview = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/communications')),
);

export const createProvider = createServerFn({ method: 'POST' })
  .validator(z.object({ code: z.string().max(40), adapter: z.string().max(40), credentials }))
  .handler(async ({ data }) =>
    call((api) => api.POST('/api/v1/admin/communications/providers', { body: data })),
  );

export const updateProvider = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid(), enabled: z.boolean().optional(), credentials }))
  .handler(async ({ data: { id, ...body } }) =>
    call((api) =>
      api.PATCH('/api/v1/admin/communications/providers/{id}', {
        params: { path: { id } },
        body,
      }),
    ),
  );

export const setRoutes = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      channel: z.enum(['SMS', 'EMAIL']),
      country: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .nullable(),
      providerIds: z.array(z.uuid()).max(10),
    }),
  )
  .handler(async ({ data }) =>
    call((api) => api.PUT('/api/v1/admin/communications/routes', { body: data })),
  );
