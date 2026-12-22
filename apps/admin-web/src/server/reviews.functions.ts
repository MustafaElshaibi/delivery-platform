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
 * Review moderation (T-REVIEW-001). The API enforces `reviews.read` / `reviews.moderate` and
 * audits every hide and restore; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type AdminReview = Schemas['AdminReviewDto'];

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

export const listReviews = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      storeId: z.uuid().optional(),
      marketId: z.uuid().optional(),
      rating: z.number().int().min(1).max(5).optional(),
      hidden: z.enum(['true', 'false']).optional(),
      cursor: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Schemas['AdminReviewPageDto']>> => {
    const { hidden, ...rest } = data;
    const query = {
      ...Object.fromEntries(Object.entries(rest).filter(([, v]) => v !== undefined)),
      ...(hidden ? { hidden: hidden === 'true' } : {}),
    };
    return call((api) => api.GET('/api/v1/admin/reviews', { params: { query } }));
  });

export const moderateReview = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      reviewId: z.uuid(),
      action: z.enum(['hide', 'restore']),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }): Promise<Result<AdminReview>> => {
    const init = {
      params: { path: { reviewId: data.reviewId } },
      body: { reason: data.reason },
    };
    return call((api) =>
      data.action === 'hide'
        ? api.POST('/api/v1/admin/reviews/{reviewId}/hide', init)
        : api.POST('/api/v1/admin/reviews/{reviewId}/restore', init),
    );
  });
