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
 * Delivery fee rules (T-PRICING-003/005, D-011), for staff with pricing.manage. The API validates,
 * checks the permission and recent authentication, and audits; the BFF only forwards.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export type DeliveryFeeRule = components['schemas']['RuleDto'];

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

export const listDeliveryFeeRules = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<DeliveryFeeRule[]>> => {
    const all = await call<DeliveryFeeRule[]>((api) =>
      api.GET('/api/v1/admin/pricing/rules', { params: { query: data } }),
    );
    return all.ok ? { ok: true, value: all.value.filter((r) => r.kind === 'DELIVERY_FEE') } : all;
  });

export const createDeliveryFeeRule = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      scope: z.enum(['STORE', 'MERCHANT', 'ZONE_PAIR', 'SERVICE_AREA', 'CITY', 'MARKET']),
      scopeId: z.uuid(),
      originAreaId: z.uuid().optional(),
      deliveryFeeMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<DeliveryFeeRule>> =>
    call((api) => api.POST('/api/v1/admin/pricing/delivery-fee-rules', { body: data })),
  );

export const retireDeliveryFeeRule = createServerFn({ method: 'POST' })
  .validator(z.object({ ruleId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<DeliveryFeeRule>> =>
    call((api) =>
      api.POST('/api/v1/admin/pricing/delivery-fee-rules/{ruleId}/retire', {
        params: { path: { ruleId: data.ruleId } },
      }),
    ),
  );
