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
 * Notification templates (T-NOTIFY-002, ADR-0037). The API checks the three template permissions
 * and the recent proof of identity for publishing; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type TemplateCatalog = Schemas['TemplateCatalogDto'];
export type TemplateList = Schemas['TemplateListDto'];
export type NotificationTemplate = Schemas['TemplateDto'];
export type TemplatePreview = Schemas['TemplatePreviewResultDto'];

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

const CHANNELS = ['IN_APP', 'PUSH', 'EMAIL', 'SMS', 'WHATSAPP'] as const;
const text = {
  key: z.string().max(64),
  channel: z.enum(CHANNELS),
  title: z.string().max(400).nullable(),
  body: z.string().max(6000),
};
const target = z.object({ id: z.uuid(), version: z.number().int().min(1) });
const path = (data: { id: string; version: number }) => ({
  params: { path: { id: data.id, version: data.version } },
});

export const templateCatalog = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<TemplateCatalog>> =>
    call((api) => api.GET('/api/v1/admin/notification-templates/catalog')),
);

export const templateList = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<TemplateList>> =>
    call((api) => api.GET('/api/v1/admin/notification-templates')),
);

export const previewTemplate = createServerFn({ method: 'POST' })
  .validator(z.object(text))
  .handler(async ({ data }): Promise<Result<TemplatePreview>> =>
    call((api) => api.POST('/api/v1/admin/notification-templates/preview', { body: data })),
  );

export const saveTemplateDraft = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      ...text,
      locale: z.enum(['ar', 'en']),
      scope: z.enum(['GLOBAL', 'COUNTRY', 'MARKET']),
      country: z
        .string()
        .regex(/^[A-Z]{2}$/)
        .nullable(),
      marketId: z.uuid().nullable(),
    }),
  )
  .handler(async ({ data }): Promise<Result<NotificationTemplate>> =>
    call((api) => api.PUT('/api/v1/admin/notification-templates/draft', { body: data })),
  );

export const publishTemplate = createServerFn({ method: 'POST' })
  .validator(target)
  .handler(async ({ data }): Promise<Result<NotificationTemplate>> =>
    call((api) =>
      api.POST('/api/v1/admin/notification-templates/{id}/versions/{version}/publish', path(data)),
    ),
  );

export const archiveTemplate = createServerFn({ method: 'POST' })
  .validator(target)
  .handler(async ({ data }): Promise<Result<NotificationTemplate>> =>
    call((api) =>
      api.POST('/api/v1/admin/notification-templates/{id}/versions/{version}/archive', path(data)),
    ),
  );

export const rollbackTemplate = createServerFn({ method: 'POST' })
  .validator(target)
  .handler(async ({ data }): Promise<Result<NotificationTemplate>> =>
    call((api) =>
      api.POST('/api/v1/admin/notification-templates/{id}/versions/{version}/rollback', path(data)),
    ),
  );

export const setWhatsappApproval = createServerFn({ method: 'POST' })
  .validator(
    target.extend({
      status: z.enum(['NOT_SUBMITTED', 'PENDING', 'APPROVED', 'REJECTED']),
      providerTemplateName: z
        .string()
        .regex(/^[a-z0-9_]{1,255}$/)
        .nullable(),
    }),
  )
  .handler(async ({ data }): Promise<Result<NotificationTemplate>> =>
    call((api) =>
      api.PUT('/api/v1/admin/notification-templates/{id}/versions/{version}/whatsapp-approval', {
        ...path(data),
        body: { status: data.status, providerTemplateName: data.providerTemplateName },
      }),
    ),
  );
