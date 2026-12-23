import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { callApi } from './call';

/** Verification documents (T-MERCHANT-006). The API allows only the merchant's owners. */
export const DOCUMENT_TYPES = [
  'COMMERCIAL_REGISTRATION',
  'OWNER_ID',
  'TAX_CERTIFICATE',
  'ACTIVITY_LICENCE',
  'FOOD_SAFETY',
  'OTHER',
] as const;
export type DocumentType = (typeof DOCUMENT_TYPES)[number];
export const DOCUMENT_FILE_TYPES = ['image/png', 'image/jpeg', 'application/pdf'] as const;
export const DOCUMENT_MAX_BYTES = 10 * 1024 * 1024;

const documentUpload = z.object({
  contentType: z.enum(DOCUMENT_FILE_TYPES),
  sizeBytes: z.number().int().min(1).max(DOCUMENT_MAX_BYTES),
  fileName: z.string().max(255).optional(),
});
const ofMerchant = z.object({ merchantId: z.uuid() });
const ofDocument = ofMerchant.extend({ documentId: z.uuid() });
const newDocument = ofMerchant.extend({ fileId: z.uuid(), type: z.enum(DOCUMENT_TYPES) });

export const startDocumentUpload = createServerFn({ method: 'POST' })
  .validator(documentUpload)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'MERCHANT_DOCUMENT', ...data } }),
    ),
  );

export const listDocuments = createServerFn({ method: 'GET' })
  .validator(ofMerchant)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/documents', { params: { path: data } }),
    ),
  );

export const addDocument = createServerFn({ method: 'POST' })
  .validator(newDocument)
  .handler(async ({ data: { merchantId, ...body } }) =>
    callApi((api) =>
      api.POST('/api/v1/merchant/merchants/{merchantId}/documents', {
        params: { path: { merchantId } },
        body,
      }),
    ),
  );

/** A short-lived link; asked for only when someone opens the file, since the API records it. */
export const documentLink = createServerFn({ method: 'POST' })
  .validator(ofDocument)
  .handler(async ({ data }) =>
    callApi((api) =>
      api.GET('/api/v1/merchant/merchants/{merchantId}/documents/{documentId}/download', {
        params: { path: data },
      }),
    ),
  );
