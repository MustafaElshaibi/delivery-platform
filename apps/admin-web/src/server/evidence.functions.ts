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
import { DOCUMENT_FILE_TYPES, DOCUMENT_MAX_BYTES, type UploadTicket } from './files.functions';

/**
 * Incident evidence (T-DELIVERY-014). The API checks who may read and attach, and audits every
 * link it issues; the BFF only forwards. Bytes go from the browser straight to storage.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export type IncidentEvidence = components['schemas']['IncidentEvidenceDto'];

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

const incident = z.object({ incidentId: z.uuid() });
const evidence = incident.extend({ evidenceId: z.uuid() });

export const listEvidence = createServerFn({ method: 'GET' })
  .validator(incident)
  .handler(async ({ data }) =>
    call<IncidentEvidence[]>((api) =>
      api.GET('/api/v1/admin/delivery-incidents/{incidentId}/evidence', {
        params: { path: data },
      }),
    ),
  );

/** A short-lived link; asked for only when someone opens the file, since the API records it. */
export const evidenceLink = createServerFn({ method: 'POST' })
  .validator(evidence)
  .handler(async ({ data }) =>
    call<components['schemas']['EvidenceLinkDto']>((api) =>
      api.GET('/api/v1/admin/delivery-incidents/{incidentId}/evidence/{evidenceId}/url', {
        params: { path: data },
      }),
    ),
  );

export const startIncidentUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      contentType: z.enum(DOCUMENT_FILE_TYPES),
      sizeBytes: z.number().int().min(1).max(DOCUMENT_MAX_BYTES),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call<UploadTicket>((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'INCIDENT_EVIDENCE', ...data } }),
    ),
  );

export const attachEvidence = createServerFn({ method: 'POST' })
  .validator(incident.extend({ fileId: z.uuid(), note: z.string().trim().max(500).optional() }))
  .handler(async ({ data: { incidentId, ...body } }) =>
    call<IncidentEvidence>((api) =>
      api.POST('/api/v1/admin/delivery-incidents/{incidentId}/evidence', {
        params: { path: { incidentId } },
        body,
      }),
    ),
  );

export const supersedeEvidence = createServerFn({ method: 'POST' })
  .validator(evidence.extend({ reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data: { reason, ...path } }) =>
    call<IncidentEvidence>((api) =>
      api.POST('/api/v1/admin/delivery-incidents/{incidentId}/evidence/{evidenceId}/supersede', {
        params: { path },
        body: { reason },
      }),
    ),
  );
