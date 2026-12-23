import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * Pictures of products (T-CATALOG-003) and branches (T-MERCHANT-008). Upload in three steps: the BFF asks the API for a presigned
 * URL, the browser PUTs the bytes straight to storage (CORS allows the portal's origin), then the
 * BFF asks the API to check and clean the file. Attaching it is `updateProduct`
 * or `setStorePictures`.
 */
export const PICTURE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export const PICTURE_MAX_BYTES = 5 * 1024 * 1024;
const PURPOSES = ['PRODUCT_IMAGE', 'STORE_IMAGE'] as const;
export type PicturePurpose = (typeof PURPOSES)[number];

export const startPictureUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      purpose: z.enum(PURPOSES),
      contentType: z.enum(PICTURE_TYPES),
      sizeBytes: z.number().int().min(1).max(PICTURE_MAX_BYTES),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(async ({ data }) => callApi((api) => api.POST('/api/v1/files/uploads', { body: data })));

export const completeUpload = createServerFn({ method: 'POST' })
  .validator(z.object({ fileId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/files/{fileId}/complete', { params: { path: { fileId: data.fileId } } }),
    ),
  );
