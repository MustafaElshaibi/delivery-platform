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

/** Merchant verification documents (T-MERCHANT-006). The API enforces `merchants.manage`. */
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
    call<UploadTicket>((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'MERCHANT_DOCUMENT', ...data } }),
    ),
  );

export const listDocuments = createServerFn({ method: 'GET' })
  .validator(ofMerchant)
  .handler(async ({ data }) =>
    call<components['schemas']['MerchantDocumentDto'][]>((api) =>
      api.GET('/api/v1/admin/merchants/{merchantId}/documents', { params: { path: data } }),
    ),
  );

export const addDocument = createServerFn({ method: 'POST' })
  .validator(newDocument)
  .handler(async ({ data: { merchantId, ...body } }) =>
    call<components['schemas']['MerchantDocumentDto']>((api) =>
      api.POST('/api/v1/admin/merchants/{merchantId}/documents', {
        params: { path: { merchantId } },
        body,
      }),
    ),
  );

/** A short-lived link; asked for only when someone opens the file, since the API records it. */
export const documentLink = createServerFn({ method: 'POST' })
  .validator(ofDocument)
  .handler(async ({ data }) =>
    call<components['schemas']['MerchantDocumentLinkDto']>((api) =>
      api.GET('/api/v1/admin/merchants/{merchantId}/documents/{documentId}/download', {
        params: { path: data },
      }),
    ),
  );

export const withdrawDocument = createServerFn({ method: 'POST' })
  .validator(ofDocument.extend({ reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }) =>
    call<components['schemas']['WithdrawnMerchantDocumentDto']>((api) => {
      const { reason, ...path } = data;
      return api.POST('/api/v1/admin/merchants/{merchantId}/documents/{documentId}/withdrawal', {
        params: { path },
        body: { reason },
      });
    }),
  );

export const reviewDocument = createServerFn({ method: 'POST' })
  .validator(
    ofDocument.extend({
      decision: z.enum(['ACCEPTED', 'REJECTED']),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data: { decision, reason, ...path } }) =>
    call<components['schemas']['MerchantDocumentDto']>((api) =>
      api.POST('/api/v1/admin/merchants/{merchantId}/documents/{documentId}/review', {
        params: { path },
        body: { decision, reason },
      }),
    ),
  );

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
