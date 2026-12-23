import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { failureFrom, handleUnauthorized, NotAuthenticatedError, withApi } from './api';

/**
 * Store applications for staff (T-MERCHANT-009). The API enforces `merchants.manage`; the
 * decision is the merchant status change (merchants.functions).
 */

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

export const APPLICATION_STATES = ['PENDING_REVIEW', 'APPROVED', 'REJECTED', 'CLOSED'] as const;

const filter = z.object({
  state: z.enum(APPLICATION_STATES).optional(),
  marketId: z.uuid().optional(),
  cityId: z.uuid().optional(),
  storeType: z
    .string()
    .regex(/^[A-Z][A-Z0-9_]{1,31}$/)
    .optional(),
});

export const listApplications = createServerFn({ method: 'GET' })
  .validator(filter)
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/merchant-applications', {
          params: { query: data },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, applications: res.data.data };
      }),
    ),
  );

export const getApplication = createServerFn({ method: 'GET' })
  .validator(z.object({ applicationId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/merchant-applications/{applicationId}', {
          params: { path: { applicationId: data.applicationId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, application: res.data.data };
      }),
    ),
  );
