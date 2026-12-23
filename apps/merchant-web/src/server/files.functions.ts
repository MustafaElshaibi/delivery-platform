import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { PICTURE_PURPOSES, PICTURE_TYPES, type PicturePurpose } from '../lib/picture';
import { callApi } from './call';

/**
 * Pictures (T-CATALOG-003, T-MERCHANT-008). Upload in three steps: the BFF asks the API for a
 * presigned URL, the browser PUTs the bytes straight to storage (CORS allows the portal's
 * origin), then the BFF asks the API to check and clean the file. Attaching it is `updateProduct`
 * or `setStorePicture`.
 */
export const startPictureUpload = createServerFn({ method: 'POST' })
  .validator(
    z
      .object({
        purpose: z.enum(Object.keys(PICTURE_PURPOSES) as [PicturePurpose, ...PicturePurpose[]]),
        contentType: z.enum(PICTURE_TYPES),
        sizeBytes: z.number().int().min(1),
        fileName: z.string().max(255).optional(),
      })
      .refine((d) => d.sizeBytes <= PICTURE_PURPOSES[d.purpose].maxBytes, { path: ['sizeBytes'] }),
  )
  .handler(async ({ data }) => callApi((api) => api.POST('/api/v1/files/uploads', { body: data })));

export const completeUpload = createServerFn({ method: 'POST' })
  .validator(z.object({ fileId: z.uuid() }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/files/{fileId}/complete', { params: { path: { fileId: data.fileId } } }),
    ),
  );
