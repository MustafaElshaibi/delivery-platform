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
 * Promo codes and store offers (ADR-0048). The API enforces `promotions.read/manage/approve`, the
 * recent sign-in, the approver rule, the market's limits and every state and version check.
 */
type Schemas = components['schemas'];
export type PromoCode = Schemas['PromotionDto'];
export type PromoCodeDetail = Schemas['PromoCodeDetailDto'];
export type StoreOffer = Schemas['StaffStoreOfferDto'];
export type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };
export interface Page<T> {
  items: T[];
  nextCursor: string | null;
}

type Api = Parameters<Parameters<typeof withApi>[0]>[0];
interface ApiResponse {
  data?: { data: unknown; meta?: unknown };
  error?: unknown;
  response: Response;
}

async function call<T>(
  request: (api: Api) => Promise<ApiResponse>,
  read: (body: NonNullable<ApiResponse['data']>) => T = (body) => body.data as T,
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

const page = <T>(body: NonNullable<ApiResponse['data']>): Page<T> => ({
  items: body.data as T[],
  nextCursor: (body.meta as { nextCursor?: string | null } | undefined)?.nextCursor ?? null,
});

const uuid = z.uuid();
const version = z.number().int().min(0);
const minor = z.string().regex(/^[1-9][0-9]{0,15}$/);
const reason = z.string().trim().min(3).max(500);
const filters = z.object({
  marketId: uuid.optional(),
  status: z.enum(['DRAFT', 'ACTIVE', 'PAUSED', 'ENDED']).optional(),
  cursor: uuid.optional(),
});

export const listPromoCodes = createServerFn({ method: 'GET' })
  .validator(filters)
  .handler(({ data }) =>
    call<Page<PromoCode>>(
      (api) => api.GET('/api/v1/admin/promo-codes', { params: { query: data } }),
      page,
    ),
  );

export const getPromoCode = createServerFn({ method: 'GET' })
  .validator(z.object({ codeId: uuid }))
  .handler(({ data }) =>
    call<PromoCodeDetail>((api) =>
      api.GET('/api/v1/admin/promo-codes/{codeId}', { params: { path: data } }),
    ),
  );

export const createPromoCode = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      marketId: uuid,
      code: z.string().min(4).max(20),
      name: z.string().min(1).max(80),
      nameAr: z.string().max(80).optional(),
      discountType: z.enum(['PERCENTAGE', 'FIXED']),
      rateBps: z.number().int().min(1).max(10_000).optional(),
      maxDiscountMinor: minor.optional(),
      amountMinor: minor.optional(),
      minItemsMinor: minor.optional(),
      firstOrderOnly: z.boolean(),
      startsAt: z.iso.datetime(),
      endsAt: z.iso.datetime(),
      budgetMinor: minor,
      perCustomerLimit: z.number().int().min(1).max(1000),
      storeTypes: z.array(z.string().min(2).max(32)).max(50).optional(),
    }),
  )
  .handler(({ data }) =>
    call<PromoCode>((api) => api.POST('/api/v1/admin/promo-codes', { body: data })),
  );

export const actOnPromoCode = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      codeId: uuid,
      action: z.enum(['activate', 'resume', 'pause', 'end']),
      expectedVersion: version,
      reason,
    }),
  )
  .handler(({ data: { codeId, action, ...body } }) =>
    call<PromoCode>((api) =>
      api.POST(`/api/v1/admin/promo-codes/{codeId}/${action}`, {
        params: { path: { codeId } },
        body,
      }),
    ),
  );

export const raisePromoCodeBudget = createServerFn({ method: 'POST' })
  .validator(z.object({ codeId: uuid, budgetMinor: minor, expectedVersion: version, reason }))
  .handler(({ data: { codeId, ...body } }) =>
    call<PromoCode>((api) =>
      api.POST('/api/v1/admin/promo-codes/{codeId}/budget', {
        params: { path: { codeId } },
        body,
      }),
    ),
  );

export const listStoreOffers = createServerFn({ method: 'GET' })
  .validator(filters.extend({ storeId: uuid.optional() }))
  .handler(({ data }) =>
    call<Page<StoreOffer>>(
      (api) => api.GET('/api/v1/admin/store-offers', { params: { query: data } }),
      page,
    ),
  );

export const actOnStoreOffer = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      offerId: uuid,
      action: z.enum(['pause', 'release', 'end']),
      expectedVersion: version,
      reason,
    }),
  )
  .handler(({ data: { offerId, action, ...body } }) =>
    call<PromoCode>((api) =>
      api.POST(`/api/v1/admin/store-offers/{offerId}/${action}`, {
        params: { path: { offerId } },
        body,
      }),
    ),
  );
