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
 * Courier cash reconciliation (T-SETTLEMENT-003): closing a courier's cash, the four-eyes review
 * of shortages, the books-vs-cash view and the daily records. The API checks permissions, the
 * four-eyes rule (by user id) and audits every step; the BFF only forwards the session.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
type Schemas = components['schemas'];
export type CashDiscrepancy = Schemas['CashDiscrepancyDto'];
export type Reconciliation = Schemas['ReconciliationDto'];
export type ReconciliationDay = Schemas['ReconciliationDayDto'];
export type CourierCash = Schemas['CourierCashDto'];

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

export const closeCourierCash = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      courierId: z.uuid(),
      countedMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/),
      expectedHeldMinor: z.string().regex(/^(0|[1-9][0-9]{0,15})$/),
      reason: z.string().trim().max(500).optional(),
      paymentIds: z.array(z.uuid()).max(200).optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<CourierCash>> =>
    call((api) =>
      api.POST('/api/v1/admin/couriers/{courierId}/cash/close', {
        params: { path: { courierId: data.courierId } },
        body: {
          countedMinor: data.countedMinor,
          expectedHeldMinor: data.expectedHeldMinor,
          ...(data.reason ? { reason: data.reason } : {}),
          ...(data.paymentIds?.length ? { paymentIds: data.paymentIds } : {}),
        },
      }),
    ),
  );

export const listCashDiscrepancies = createServerFn({ method: 'GET' })
  .validator(
    z.object({
      marketId: z.uuid(),
      status: z.enum(['OPEN', 'PROPOSED', 'RESOLVED']).optional(),
      courierId: z.uuid().optional(),
    }),
  )
  .handler(async ({ data }): Promise<Result<CashDiscrepancy[]>> =>
    call((api) =>
      api.GET('/api/v1/admin/cash-discrepancies', {
        params: {
          query: {
            marketId: data.marketId,
            ...(data.status ? { status: data.status } : {}),
            ...(data.courierId ? { courierId: data.courierId } : {}),
          },
        },
      }),
    ),
  );

export const decideCashDiscrepancy = createServerFn({ method: 'POST' })
  .validator(
    z.discriminatedUnion('step', [
      z.object({
        step: z.literal('propose'),
        id: z.uuid(),
        resolution: z.enum(['COURIER_RESPONSIBLE', 'WRITE_OFF', 'NO_LEDGER_EFFECT']),
        reason: z.string().trim().max(500),
      }),
      z.object({ step: z.literal('approve'), id: z.uuid() }),
      z.object({
        step: z.literal('reject'),
        id: z.uuid(),
        reason: z.string().trim().max(500).optional(),
      }),
    ]),
  )
  .handler(async ({ data }): Promise<Result<CashDiscrepancy>> =>
    call((api) => {
      const params = { path: { id: data.id } };
      if (data.step === 'propose') {
        return api.POST('/api/v1/admin/cash-discrepancies/{id}/propose', {
          params,
          body: { resolution: data.resolution, reason: data.reason },
        });
      }
      if (data.step === 'approve') {
        return api.POST('/api/v1/admin/cash-discrepancies/{id}/approve', { params });
      }
      return api.POST('/api/v1/admin/cash-discrepancies/{id}/reject', {
        params,
        body: data.reason ? { reason: data.reason } : {},
      });
    }),
  );

export const cashReconciliation = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<Reconciliation>> =>
    call((api) =>
      api.GET('/api/v1/admin/cash-reconciliation', {
        params: { query: { marketId: data.marketId } },
      }),
    ),
  );
