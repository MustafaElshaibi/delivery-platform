import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { call } from './call';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/**
 * The audit trail (T-WEB-009). Read-only: there is no write call, here or in the API. The API
 * enforces `audit.read` and redacts metadata.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
/** The metadata is free JSON: it crosses to the browser as text, ready to show. */
export type AuditEntry = Omit<Schemas['AuditLogEntryDto'], 'metadata'> & { metadata: string };
export type AuditPage = Omit<Schemas['AuditLogPageDto'], 'items'> & { items: AuditEntry[] };

export const listAuditLog = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      actorId: z.uuid().optional(),
      action: z
        .string()
        .regex(/^[A-Za-z0-9_.-]{1,100}$/)
        .optional(),
      resourceType: z.string().min(1).max(64).optional(),
      resourceId: z.string().min(1).max(128).optional(),
      requestId: z.string().min(1).max(128).optional(),
      from: z.iso.datetime().optional(),
      to: z.iso.datetime().optional(),
      cursor: z.string().max(256).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<AuditPage>> => {
    const query = Object.fromEntries(Object.entries(data).filter(([, v]) => v !== undefined));
    try {
      return await withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/audit-logs', { params: { query } });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        const page = res.data.data;
        return {
          ok: true as const,
          value: {
            ...page,
            items: page.items.map((entry) => ({
              ...entry,
              metadata: Object.keys(entry.metadata).length
                ? JSON.stringify(entry.metadata, null, 2)
                : '',
            })),
          },
        };
      });
    } catch (error) {
      if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
      throw error;
    }
  });

/** The actions and record types of the latest entries, for the filters. */
export const auditTerms = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/audit-logs/terms')),
);
