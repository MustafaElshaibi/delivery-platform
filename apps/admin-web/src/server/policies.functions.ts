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
 * Business policies (DC-001, ADR-0012) and courier cash custody (D-012). The API validates every
 * value, checks the permission each policy names, and audits every change; the BFF only forwards
 * the session and returns `{ ok, value }` or the API's error.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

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

/** Policy values are JSON objects; typed as such so server functions can serialize them. */
export type JsonValue =
  string | number | boolean | null | JsonValue[] | { [key: string]: JsonValue };
export type JsonObject = { [key: string]: JsonValue };
type Schemas = components['schemas'];
export type PolicyDefinition = Omit<Schemas['PolicyDefinitionDto'], 'defaultValue'> & {
  defaultValue: JsonObject | null;
};
export type PolicyScopeView = Omit<
  Schemas['PolicyScopeViewDto'],
  'override' | 'inherited' | 'effective' | 'upcoming'
> & {
  upcoming: (Omit<Schemas['UpcomingPolicyChangeDto'], 'value'> & { value: JsonObject | null })[];
  override: JsonObject | null;
  inherited: Omit<Schemas['PolicyScopeViewDto']['inherited'], 'value'> & {
    value: JsonObject | null;
  };
  effective: JsonObject | null;
};
export type PolicyRevision = Omit<Schemas['PolicyRevisionDto'], 'value' | 'previousValue'> & {
  value: JsonObject | null;
  previousValue: JsonObject | null;
};

/** Like call, with the JSON-typed shape of the response (policy values are free-form JSON). */
async function callAs<R>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<ApiResponse<unknown>>,
): Promise<Result<R>> {
  return (await call(request)) as Result<R>;
}

const SCOPES = [
  'PLATFORM',
  'COUNTRY',
  'MARKET',
  'REGION',
  'CITY',
  'SERVICE_AREA',
  'MERCHANT',
  'STORE',
  'COURIER',
] as const;
const key = z.string().regex(/^[a-z][a-z_]*(\.[a-z][a-z_]*)+$/);
const scoped = z.object({
  key,
  scope: z.enum(SCOPES),
  // A country's subject id is derived from its code, so it is not an RFC 4122 UUID.
  subjectId: z.guid().optional(),
});

export const policyCatalogue = createServerFn({ method: 'GET' }).handler(async () =>
  callAs<PolicyDefinition[]>((api) => api.GET('/api/v1/admin/policies')),
);

export const mapProviders = createServerFn({ method: 'GET' }).handler(async () =>
  call((api) => api.GET('/api/v1/admin/maps/providers')),
);

export const policySubjects = createServerFn({ method: 'GET' })
  .validator(z.object({ scope: z.enum(SCOPES) }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/policies/subjects/{scope}', {
        params: { path: { scope: data.scope } },
      }),
    ),
  );

export const policyView = createServerFn({ method: 'GET' })
  .validator(scoped)
  .handler(async ({ data }): Promise<Result<PolicyScopeView>> =>
    callAs<PolicyScopeView>((api) =>
      api.GET('/api/v1/admin/policies/{key}/scopes/{scope}', {
        params: {
          path: { key: data.key, scope: data.scope },
          query: data.subjectId ? { subjectId: data.subjectId } : {},
        },
      }),
    ),
  );

export const policyHistory = createServerFn({ method: 'GET' })
  .validator(scoped)
  .handler(async ({ data }): Promise<Result<PolicyRevision[]>> =>
    callAs<PolicyRevision[]>((api) =>
      api.GET('/api/v1/admin/policies/{key}/scopes/{scope}/history', {
        params: {
          path: { key: data.key, scope: data.scope },
          query: data.subjectId ? { subjectId: data.subjectId } : {},
        },
      }),
    ),
  );

export const changePolicy = createServerFn({ method: 'POST' })
  .validator(
    scoped.extend({
      // The API validates the shape against the policy's schema.
      value: z.record(z.string(), z.json()).nullable(),
      reason: z.string().trim().min(3).max(500),
      expectedRevision: z.number().int().min(0),
      effectiveFrom: z.iso.datetime().optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<PolicyScopeView>> =>
    callAs<PolicyScopeView>((api) =>
      api.PUT('/api/v1/admin/policies/{key}/scopes/{scope}', {
        params: {
          path: { key: data.key, scope: data.scope },
          query: data.subjectId ? { subjectId: data.subjectId } : {},
        },
        body: {
          value: data.value,
          reason: data.reason,
          expectedRevision: data.expectedRevision,
          ...(data.effectiveFrom ? { effectiveFrom: data.effectiveFrom } : {}),
        },
      }),
    ),
  );

export const cancelScheduledPolicy = createServerFn({ method: 'POST' })
  .validator(
    scoped.extend({
      revision: z.number().int().min(1),
      reason: z.string().trim().min(3).max(500),
      expectedRevision: z.number().int().min(0),
    }),
  )
  .handler(async ({ data }): Promise<Result<PolicyScopeView>> =>
    callAs<PolicyScopeView>((api) =>
      api.POST('/api/v1/admin/policies/{key}/scopes/{scope}/scheduled/{revision}/cancel', {
        params: {
          path: { key: data.key, scope: data.scope, revision: data.revision },
          query: data.subjectId ? { subjectId: data.subjectId } : {},
        },
        body: { reason: data.reason, expectedRevision: data.expectedRevision },
      }),
    ),
  );

export const courierCash = createServerFn({ method: 'GET' })
  .validator(z.object({ courierId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/couriers/{courierId}/cash', {
        params: { path: { courierId: data.courierId } },
      }),
    ),
  );

export const recordCashHandover = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      courierId: z.uuid(),
      amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call((api) =>
      api.POST('/api/v1/admin/couriers/{courierId}/cash/handovers', {
        params: { path: { courierId: data.courierId } },
        body: { amountMinor: data.amountMinor, ...(data.note ? { note: data.note } : {}) },
      }),
    ),
  );
