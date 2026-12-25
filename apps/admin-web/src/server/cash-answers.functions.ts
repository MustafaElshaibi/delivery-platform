import type { components } from '@dp/api-client';
import { redirect } from '@tanstack/react-router';
import { createServerFn } from '@tanstack/react-start';
import { z } from 'zod';
import { cashAnswerQuery } from '../lib/cash-answers';
import {
  type ApiFailure,
  failureFrom,
  handleUnauthorized,
  NotAuthenticatedError,
  withApi,
} from './api';

/** Customers' cash answers and couriers' declared change (T-PAY-CASH-005). The API checks access. */
type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type CashAnswer = Schemas['CashAnswerDto'];
export type OwnChange = Schemas['OwnChangeDto'];

interface ApiResponse {
  data?: { data: unknown; meta?: unknown };
  error?: unknown;
  response: Response;
}

async function call<T>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<ApiResponse>,
  read: (body: NonNullable<ApiResponse['data']>) => T,
): Promise<Result<T>> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, value: read(res.data) };
    });
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

export const listCashAnswers = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: z.uuid(),
      state: z.enum(['waiting', 'reviewed', 'all']),
      answer: z.enum(['CORRECT', 'TIP', 'NOT_TIP', 'WRONG']).optional(),
      cursor: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ items: CashAnswer[]; nextCursor: string | null }>> =>
    call(
      (api) => api.GET('/api/v1/admin/cash-answers', { params: { query: cashAnswerQuery(data) } }),
      (body) => ({
        items: body.data as CashAnswer[],
        nextCursor: (body.meta as { nextCursor?: string | null } | undefined)?.nextCursor ?? null,
      }),
    ),
  );

export const reviewCashAnswer = createServerFn({ method: 'POST' })
  .validator(z.object({ id: z.uuid(), note: z.string().trim().min(3).max(500) }))
  .handler(async ({ data }): Promise<Result<CashAnswer>> =>
    call(
      (api) =>
        api.POST('/api/v1/admin/cash-answers/{id}/review', {
          params: { path: { id: data.id } },
          body: { note: data.note },
        }),
      (body) => body.data as CashAnswer,
    ),
  );

export const courierOwnChange = createServerFn({ method: 'GET' })
  .validator(z.object({ courierId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<OwnChange | null>> =>
    call(
      (api) =>
        api.GET('/api/v1/admin/couriers/{courierId}/own-change', {
          params: { path: { courierId: data.courierId } },
        }),
      (body) => (body.data ?? null) as OwnChange | null,
    ),
  );
