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
 * Data Retention (T-OPS-006, D-023). Staff with retention.read see periods, runs and holds and may
 * dry-run; only retention.manage places and releases holds. The API checks and audits; the BFF
 * only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type RetentionOverview = Schemas['RetentionOverviewDto'];
export type RetentionRun = Schemas['RetentionRunDto'];
export type RetentionHold = Schemas['RetentionHoldDto'];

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

export const retentionOverview = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<RetentionOverview>> => call((api) => api.GET('/api/v1/admin/retention')),
);

export const retentionRuns = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<RetentionRun[]>> =>
    call((api) => api.GET('/api/v1/admin/retention/runs', { params: { query: { limit: 20 } } })),
);

export const retentionHolds = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<RetentionHold[]>> =>
    call((api) => api.GET('/api/v1/admin/retention/holds')),
);

export const retentionDryRun = createServerFn({ method: 'POST' }).handler(
  async (): Promise<Result<RetentionRun[]>> =>
    call((api) => api.POST('/api/v1/admin/retention/dry-runs', { body: {} })),
);

export const placeRetentionHold = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      scope: z.enum(['PLATFORM', 'COUNTRY', 'MARKET', 'USER']),
      countryCode: z.string().length(2).optional(),
      marketId: z.uuid().optional(),
      userId: z.uuid().optional(),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }): Promise<Result<RetentionHold>> =>
    call((api) => api.POST('/api/v1/admin/retention/holds', { body: data })),
  );

export const releaseRetentionHold = createServerFn({ method: 'POST' })
  .validator(z.object({ holdId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<RetentionHold>> =>
    call((api) =>
      api.POST('/api/v1/admin/retention/holds/{holdId}/release', {
        params: { path: { holdId: data.holdId } },
        body: { reason: data.reason },
      }),
    ),
  );
