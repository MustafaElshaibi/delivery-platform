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
 * Courier hand-ins by order (T-SETTLEMENT-009). The API checks permissions, amounts and the
 * four-eyes rule; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type CashReceipt = Schemas['CashReceiptDto'];
export type CashAttention = Schemas['CashAttentionDto'];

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

export const recordHandIn = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      courierId: z.uuid(),
      paymentIds: z.array(z.uuid()).min(1).max(200),
      amountMinor: z.string().regex(/^[1-9][0-9]{0,15}$/),
      allowPartlyCoveredOrder: z.boolean(),
      note: z.string().trim().max(500).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<Schemas['CourierCashDto']>> =>
    call((api) =>
      api.POST('/api/v1/admin/couriers/{courierId}/cash/handovers', {
        params: { path: { courierId: data.courierId } },
        body: {
          paymentIds: data.paymentIds,
          amountMinor: data.amountMinor,
          ...(data.allowPartlyCoveredOrder ? { allowPartlyCoveredOrder: true } : {}),
          ...(data.note ? { note: data.note } : {}),
        },
      }),
    ),
  );

export const cashReceipt = createServerFn({ method: 'GET' })
  .validator(z.object({ courierId: z.uuid(), handoverId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<CashReceipt>> =>
    call((api) =>
      api.GET('/api/v1/admin/couriers/{courierId}/cash/handovers/{handoverId}', {
        params: { path: data },
      }),
    ),
  );

export const cashAttention = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<CashAttention>> =>
    call((api) =>
      api.GET('/api/v1/admin/cash-hand-ins/attention', {
        params: { query: { marketId: data.marketId } },
      }),
    ),
  );

export const reviewCashDispute = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid(), note: z.string().trim().max(500) }))
  .handler(async ({ data }): Promise<Result<CashReceipt>> =>
    call((api) =>
      api.POST('/api/v1/admin/cash-hand-ins/{id}/review', {
        params: { path: { id: data.id } },
        body: { note: data.note },
      }),
    ),
  );
