import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * Product pictures (T-CATALOG-003). Upload in three steps: the BFF asks the API for a presigned
 * URL, the browser PUTs the bytes straight to storage (CORS allows the portal's origin), then the
 * BFF asks the API to check and clean the file. Attaching it to a product is `updateProduct`.
 */
export const PRODUCT_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const PRODUCT_IMAGE_MAX_BYTES = 5 * 1024 * 1024;

export const startProductImageUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      contentType: z.enum(PRODUCT_IMAGE_TYPES),
      sizeBytes: z.number().int().min(1).max(PRODUCT_IMAGE_MAX_BYTES),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'PRODUCT_IMAGE', ...data } }),
    ),
  );

export const completeUpload = createServerFn({ method: 'POST' })
  .validator(z.object({ fileId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/files/{fileId}/complete', { params: { path: { fileId: data.fileId } } }),
    ),
  );
