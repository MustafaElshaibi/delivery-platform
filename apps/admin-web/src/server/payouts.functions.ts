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
 * Courier payout rules (T-DELIVERY-010, D-011). Staff with policies.read see them; Finance
 * (policies.finance.manage) adds versions and retires them. The API validates amounts, checks the
 * permission and audits every change; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type PayoutRule = Schemas['PayoutRuleDto'];
export type PayoutScopeOptions = Schemas['PayoutScopeOptionsDto'];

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

const minor = z.string().regex(/^(0|[1-9][0-9]{0,15})$/);

export const payoutScopes = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<PayoutScopeOptions>> =>
    call((api) =>
      api.GET('/api/v1/admin/courier-payout-rules/scopes', {
        params: { query: { marketId: data.marketId } },
      }),
    ),
  );

export const listPayoutRules = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<PayoutRule[]>> =>
    call((api) =>
      api.GET('/api/v1/admin/courier-payout-rules', {
        params: { query: { marketId: data.marketId } },
      }),
    ),
  );

export const createPayoutRule = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('strategy', [
      z.object({
        scope: z.enum(['SERVICE_AREA', 'CITY', 'MARKET']),
        scopeId: z.uuid(),
        strategy: z.literal('FIXED'),
        baseMinor: minor,
        note: z.string().trim().max(500).optional(),
      }),
      z.object({
        scope: z.enum(['SERVICE_AREA', 'CITY', 'MARKET']),
        scopeId: z.uuid(),
        strategy: z.literal('BASE_PLUS_DISTANCE'),
        baseMinor: minor,
        perKmMinor: minor,
        note: z.string().trim().max(500).optional(),
      }),
    ]),
  )
  .handler(async ({ data }): Promise<Result<PayoutRule>> =>
    call((api) =>
      api.POST('/api/v1/admin/courier-payout-rules', {
        body: {
          scope: data.scope,
          scopeId: data.scopeId,
          strategy: data.strategy,
          baseMinor: data.baseMinor,
          ...(data.strategy === 'BASE_PLUS_DISTANCE' ? { perKmMinor: data.perKmMinor } : {}),
          ...(data.note ? { note: data.note } : {}),
        },
      }),
    ),
  );

export const retirePayoutRule = createServerFn({ method: 'POST' })
  .validator(z.object({ ruleId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<PayoutRule>> =>
    call((api) =>
      api.POST('/api/v1/admin/courier-payout-rules/{ruleId}/retire', {
        params: { path: { ruleId: data.ruleId } },
      }),
    ),
  );
