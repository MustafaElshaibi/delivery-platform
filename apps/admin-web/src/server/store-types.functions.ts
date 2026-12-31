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
 * Store types (D-068). The API enforces `store_types.manage`, the extra checks for regulated types
 * and the version of each change; the BFF only forwards the session.
 */

export type StoreType = components['schemas']['StoreTypeDto'];
type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

export const STORE_TYPE_ICONS = [
  'restaurant',
  'grocery',
  'supermarket',
  'shop',
  'pharmacy',
  'home_kitchen',
  'bakery',
  'flowers',
  'electronics',
  'other',
] as const;
export const REQUIRABLE_DOCUMENTS = [
  'COMMERCIAL_REGISTRATION',
  'OWNER_ID',
  'TAX_CERTIFICATE',
  'ACTIVITY_LICENCE',
  'FOOD_SAFETY',
  'OTHER',
] as const;

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

const fields = z.object({
  name: z.string().trim().min(1).max(80),
  nameAr: z.string().trim().min(1).max(80),
  icon: z.enum(STORE_TYPE_ICONS),
  sortOrder: z.number().int().min(0).max(100000),
  status: z.enum(['ACTIVE', 'INACTIVE']),
  defaultInventoryMode: z.enum(['AVAILABILITY_ONLY', 'TRACKED']),
  asksMissingItems: z.boolean(),
  sellsFood: z.boolean(),
  hidesAddress: z.boolean(),
  regulated: z.boolean(),
  requiredDocuments: z.array(z.enum(REQUIRABLE_DOCUMENTS)),
});
const reason = z.string().trim().min(3).max(500).optional();

export const listStoreTypes = createServerFn({ method: 'GET' }).handler(async () =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.GET('/api/v1/admin/store-types');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, types: res.data.data };
    }),
  ),
);

export const createStoreType = createServerFn({ method: 'POST' })
  .validator(fields.extend({ code: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/) }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/store-types', { body: data });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const updateStoreType = createServerFn({ method: 'POST' })
  .validator(
    fields
      .partial()
      .extend({ storeTypeId: z.uuid(), expectedVersion: z.number().int().min(0), reason }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const { storeTypeId, ...body } = data;
        const res = await api.PATCH('/api/v1/admin/store-types/{storeTypeId}', {
          params: { path: { storeTypeId } },
          body,
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const setStoreTypeMarket = createServerFn({ method: 'POST' })
  .validator(z.object({ storeTypeId: z.uuid(), marketId: z.uuid(), enabled: z.boolean(), reason }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const { storeTypeId, marketId, ...body } = data;
        const res = await api.PUT('/api/v1/admin/store-types/{storeTypeId}/markets/{marketId}', {
          params: { path: { storeTypeId, marketId } },
          body,
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** D-102: whether stores of this kind may offer orders for a later time in this market. */
export const setStoreTypeLaterOrders = createServerFn({ method: 'POST' })
  .validator(z.object({ storeTypeId: z.uuid(), marketId: z.uuid(), allowed: z.boolean(), reason }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const { storeTypeId, marketId, ...body } = data;
        const res = await api.PUT(
          '/api/v1/admin/store-types/{storeTypeId}/markets/{marketId}/later-orders',
          { params: { path: { storeTypeId, marketId } }, body },
        );
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );
