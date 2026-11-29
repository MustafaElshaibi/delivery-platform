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
 * Files (T-STORAGE-001, ADR-0022) for the console. Upload in three steps: the BFF asks the API
 * for a presigned URL, the browser PUTs the bytes straight to storage (CORS allows the console's
 * origin), then the BFF asks the API to check and finish the file. The bytes never pass through
 * the BFF.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export type UploadTicket = components['schemas']['UploadTicketDto'];
export type StoredFile = components['schemas']['FileDto'];

async function call<T>(
  request: (
    api: Parameters<Parameters<typeof withApi>[0]>[0],
  ) => Promise<{ data?: { data: T }; error?: unknown; response: Response }>,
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

export const startBrandingUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
      sizeBytes: z
        .number()
        .int()
        .min(1)
        .max(2 * 1024 * 1024),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call<UploadTicket>((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'BRANDING_ASSET', ...data } }),
    ),
  );

export const completeUpload = createServerFn({ method: 'POST' })
  .validator(z.object({ fileId: z.uuid() }))
  .handler(async ({ data }) =>
    call<StoredFile>((api) =>
      api.POST('/api/v1/files/{fileId}/complete', { params: { path: { fileId: data.fileId } } }),
    ),
  );

export const fileView = createServerFn({ method: 'GET' })
  .validator(z.object({ fileId: z.uuid() }))
  .handler(async ({ data }) =>
    call<StoredFile>((api) =>
      api.GET('/api/v1/files/{fileId}', { params: { path: { fileId: data.fileId } } }),
    ),
  );
