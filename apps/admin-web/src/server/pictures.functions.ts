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
 * Pictures of a branch and its products (T-MERCHANT-010). The API enforces `merchants.manage` and
 * audits every take-down with its reason; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];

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

export const listProductPictures = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<Schemas['ProductPictureDto'][]>> =>
    call((api) =>
      api.GET('/api/v1/admin/stores/{storeId}/product-pictures', { params: { path: data } }),
    ),
  );

export const takeDownPicture = createServerFn({ method: 'POST' })
  .validator(z.object({ fileId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<Schemas['OkDto']>> =>
    call((api) =>
      api.POST('/api/v1/admin/files/{fileId}/take-down', {
        params: { path: { fileId: data.fileId } },
        body: { reason: data.reason },
      }),
    ),
  );
