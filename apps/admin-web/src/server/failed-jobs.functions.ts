import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import {
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
  type ApiFailure,
} from './api';

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type FailedJob = Schemas['FailedJobDto'];
export type FailedJobPage = Schemas['FailedJobPageDto'];

async function call<T>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<{
    data?: { data: T };
    error?: unknown;
    response: Response;
  }>,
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

export const failedJobs = createServerFn({ method: 'GET' })
  .validator(z.object({ offset: z.number().int().min(0), eventType: z.string().optional() }))
  .handler(async ({ data }): Promise<Result<FailedJobPage>> =>
    call((api) =>
      api.GET('/api/v1/admin/failed-jobs', {
        params: { query: { offset: data.offset, limit: 20, eventType: data.eventType } },
      }),
    ),
  );

export const retryFailedJob = createServerFn({ method: 'POST' })
  .validator(z.object({ jobId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/failed-jobs/{jobId}/retry', {
        params: { path: { jobId: data.jobId } },
        body: { reason: data.reason },
      }),
    ),
  );

export const failedJobDetail = createServerFn({ method: 'GET' })
  .validator(z.object({ jobId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<FailedJob>> =>
    call((api) =>
      api.GET('/api/v1/admin/failed-jobs/{jobId}', {
        params: { path: { jobId: data.jobId } },
      }),
    ),
  );

/** The kinds of the jobs that failed, with how many of each there are. */
export const failedJobTypes = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/failed-jobs/event-types')),
);
