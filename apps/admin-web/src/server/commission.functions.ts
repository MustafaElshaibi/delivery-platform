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
 * Merchant commission rules (T-PRICING-003/004, D-011), for staff with pricing.manage. The API
 * validates, checks the permission and recent authentication, and audits; the BFF only forwards.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type CommissionRule = Schemas['RuleDto'];
export type PricingScopeOptions = Schemas['PricingScopeOptionsDto'];
export type EffectiveCommission = Schemas['EffectiveCommissionDto'];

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

export const pricingScopes = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<PricingScopeOptions>> =>
    call((api) => api.GET('/api/v1/admin/pricing/scopes', { params: { query: data } })),
  );

export const listCommissionRules = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<CommissionRule[]>> => {
    const all = await call<CommissionRule[]>((api) =>
      api.GET('/api/v1/admin/pricing/rules', { params: { query: data } }),
    );
    return all.ok ? { ok: true, value: all.value.filter((r) => r.kind === 'COMMISSION') } : all;
  });

export const effectiveCommission = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid(), serviceAreaId: z.uuid().optional() }))
  .handler(async ({ data }): Promise<Result<EffectiveCommission>> =>
    call((api) =>
      api.GET('/api/v1/admin/pricing/commission-effective', { params: { query: data } }),
    ),
  );

export const createCommissionRule = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      scope: z.enum(['STORE', 'MERCHANT', 'SERVICE_AREA', 'CITY', 'CATEGORY', 'MARKET']),
      scopeId: z.uuid(),
      storeKind: z
        .string()
        .regex(/^[A-Z][A-Z0-9_]{1,31}$/)
        .optional(),
      strategy: z.enum(['PERCENTAGE', 'FIXED']),
      rateBps: z.number().int().min(0).max(10_000).optional(),
      fixedMinor: z
        .string()
        .regex(/^(0|[1-9][0-9]{0,15})$/)
        .optional(),
      promotional: z.boolean().optional(),
      validUntil: z.iso.datetime().optional(),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<CommissionRule>> =>
    call((api) => api.POST('/api/v1/admin/pricing/commission-rules', { body: data })),
  );

export const retireCommissionRule = createServerFn({ method: 'POST' })
  .validator(z.object({ ruleId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<CommissionRule>> =>
    call((api) =>
      api.POST('/api/v1/admin/pricing/commission-rules/{ruleId}/retire', {
        params: { path: { ruleId: data.ruleId } },
      }),
    ),
  );
