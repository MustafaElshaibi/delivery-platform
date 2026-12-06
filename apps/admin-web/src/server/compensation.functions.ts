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
 * Compensation proposals (T-DELIVERY-014). The API checks the permission, recent authentication
 * and the four-eyes rule, and audits; the BFF only forwards.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type Compensation = Schemas['CompensationDto'];
export type CompensationCandidate = Schemas['CompensationCandidateDto'];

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

export const listCompensation = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<Compensation[]>> =>
    call((api) => api.GET('/api/v1/admin/compensation-proposals')),
);

export const listCompensationCandidates = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<CompensationCandidate[]>> =>
    call((api) => api.GET('/api/v1/admin/compensation-candidates')),
);

export const proposeCompensation = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      incidentId: z.uuid(),
      beneficiary: z.enum(['COURIER', 'MERCHANT']),
      amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
      reason: z.string().trim().max(500),
    }),
  )
  .handler(async ({ data: { incidentId, ...body } }): Promise<Result<Compensation>> =>
    call((api) =>
      api.POST('/api/v1/admin/delivery-incidents/{incidentId}/compensation-proposals', {
        params: { path: { incidentId } },
        body,
      }),
    ),
  );

export const decideCompensation = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid(), step: z.enum(['approve', 'reject']) }))
  .handler(async ({ data }): Promise<Result<Compensation>> =>
    call((api) => {
      const options = { params: { path: { id: data.id } }, body: {} };
      return data.step === 'approve'
        ? api.POST('/api/v1/admin/compensation-proposals/{id}/approve', options)
        : api.POST('/api/v1/admin/compensation-proposals/{id}/reject', options);
    }),
  );
