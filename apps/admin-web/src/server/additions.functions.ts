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
 * Courier pay additions (T-DELIVERY-012, D-011): waiting, failed-delivery and return-trip rates,
 * and manual bonuses with a four-eyes decision. The API checks permissions, recent authentication
 * and the four-eyes rule, and audits; the BFF only forwards.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type AdditionRule = Schemas['AdditionRuleDto'];
export type CourierAddition = Schemas['CourierAdditionDto'];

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

const minor = z.string().regex(/^[1-9][0-9]{0,15}$/);
const note = z.string().trim().max(500).optional();
const target = {
  scope: z.enum(['COURIER', 'SERVICE_AREA', 'CITY', 'MARKET']),
  scopeId: z.uuid(),
  /** COURIER rates only; the API requires it there. */
  reason: z.string().trim().min(3).max(500).optional(),
};

export const listAdditionRules = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<AdditionRule[]>> =>
    call((api) =>
      api.GET('/api/v1/admin/courier-addition-rules', {
        params: { query: { marketId: data.marketId } },
      }),
    ),
  );

export const createAdditionRule = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('kind', [
      z.object({
        ...target,
        kind: z.literal('WAITING_TIME'),
        perMinuteMinor: minor,
        graceMinutes: z.number().int().min(0).max(1440),
        capMinor: minor.optional(),
        note,
      }),
      z.object({
        ...target,
        kind: z.enum(['FAILED_DELIVERY', 'RETURN_TRIP']),
        fixedMinor: minor,
        note,
      }),
    ]),
  )
  .handler(async ({ data }): Promise<Result<AdditionRule>> =>
    call((api) => api.POST('/api/v1/admin/courier-addition-rules', { body: data })),
  );

export const retireAdditionRule = createServerFn({ method: 'POST' })
  .validator(z.object({ ruleId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<AdditionRule>> =>
    call((api) =>
      api.POST('/api/v1/admin/courier-addition-rules/{ruleId}/retire', {
        params: { path: { ruleId: data.ruleId } },
      }),
    ),
  );

export const listAdditions = createServerFn({ method: 'GET' }).handler(
  async (): Promise<Result<CourierAddition[]>> =>
    call((api) => api.GET('/api/v1/admin/courier-pay-additions')),
);

export const proposeAddition = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      deliveryId: z.uuid(),
      marketId: z.uuid(),
      kind: z.enum(['BONUS', 'ADJUSTMENT']),
      amountMinor: minor,
      reason: z.string().trim().max(500),
    }),
  )
  .handler(async ({ data: { deliveryId, ...body } }): Promise<Result<CourierAddition>> =>
    call((api) =>
      api.POST('/api/v1/admin/deliveries/{deliveryId}/courier-pay-additions', {
        params: { path: { deliveryId } },
        body,
      }),
    ),
  );

export const decideAddition = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid(), step: z.enum(['approve', 'reject']) }))
  .handler(async ({ data }): Promise<Result<CourierAddition>> =>
    call((api) => {
      const options = { params: { path: { id: data.id } }, body: {} };
      return data.step === 'approve'
        ? api.POST('/api/v1/admin/courier-pay-additions/{id}/approve', options)
        : api.POST('/api/v1/admin/courier-pay-additions/{id}/reject', options);
    }),
  );

export const decideAdditionRule = createServerFn({ method: 'POST' })
  .validator(z.object({ ruleId: z.uuid(), step: z.enum(['approve', 'reject']) }))
  .handler(async ({ data }): Promise<Result<AdditionRule>> =>
    call((api) => {
      const options = { params: { path: { ruleId: data.ruleId } }, body: {} };
      return data.step === 'approve'
        ? api.POST('/api/v1/admin/courier-addition-rules/{ruleId}/approve', options)
        : api.POST('/api/v1/admin/courier-addition-rules/{ruleId}/reject', options);
    }),
  );

export const proposeReversal = createServerFn({ method: 'POST' })
  .validator(z.object({ additionId: z.uuid(), reason: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<CourierAddition>> =>
    call((api) =>
      api.POST('/api/v1/admin/courier-pay-additions/{id}/reversals', {
        params: { path: { id: data.additionId } },
        body: { reason: data.reason },
      }),
    ),
  );

export const decideReversal = createServerFn({ method: 'POST' })
  .validator(z.object({ reversalId: z.uuid(), step: z.enum(['approve', 'reject']) }))
  .handler(async ({ data }): Promise<Result<CourierAddition>> =>
    call((api) => {
      const options = { params: { path: { id: data.reversalId } }, body: {} };
      return data.step === 'approve'
        ? api.POST('/api/v1/admin/courier-pay-addition-reversals/{id}/approve', options)
        : api.POST('/api/v1/admin/courier-pay-addition-reversals/{id}/reject', options);
    }),
  );
