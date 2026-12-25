import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/**
 * Importing a branch's catalogue from a file (T-CATALOG-007). The file passes through untouched;
 * the API reads, checks and saves it.
 */

const storeId = z.uuid();
// The API takes 512 kB; this only keeps an absurd upload out of the BFF.
const fileBase64 = z.string().max(1_000_000);

export const getImportFile = createServerFn({ method: 'POST' })
  .validator(z.object({ storeId, language: z.enum(['en', 'ar']) }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/stores/{storeId}/catalog/import/file', {
        params: { path: { storeId: data.storeId }, query: { language: data.language } },
      }),
    ),
  );

export const previewImport = createServerFn({ method: 'POST' })
  .validator(z.object({ storeId, fileBase64 }))
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/catalog/import/preview', {
        params: { path: { storeId: data.storeId } },
        body: { fileBase64: data.fileBase64 },
      }),
    ),
  );

export const confirmImport = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId,
      fileBase64,
      fingerprint: z.string().regex(/^[0-9a-f]{64}$/),
      idempotencyKey: z.uuid(),
    }),
  )
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/stores/{storeId}/catalog/import', {
        params: {
          path: { storeId: data.storeId },
          header: { 'Idempotency-Key': data.idempotencyKey },
        },
        body: { fileBase64: data.fileBase64, fingerprint: data.fingerprint },
      }),
    ),
  );
