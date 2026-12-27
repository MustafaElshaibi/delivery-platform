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
 * Merchant onboarding for platform staff (D-022). The API enforces `merchants.manage`, the
 * market/city rule, status transitions and invitation rules; the BFF only forwards the session.
 */

export type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

export const listMerchants = createServerFn({ method: 'GET' }).handler(async () =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.GET('/api/v1/admin/merchants');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, merchants: res.data.data };
    }),
  ),
);

export const getMerchant = createServerFn({ method: 'GET' })
  .validator(z.object({ merchantId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/merchants/{merchantId}', {
          params: { path: { merchantId: data.merchantId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, merchant: res.data.data };
      }),
    ),
  );

export const createMerchant = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      name: z.string().trim().min(1).max(150),
      nameAr: z.string().trim().max(150).optional(),
      contactEmail: z.email().optional(),
      marketId: z.uuid(),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ merchantId: string }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/merchants', {
          body: {
            name: data.name,
            marketId: data.marketId,
            ...(data.nameAr ? { nameAr: data.nameAr } : {}),
            ...(data.contactEmail ? { contactEmail: data.contactEmail } : {}),
          },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, merchantId: res.data.data.id };
      }),
    ),
  );

export const setMerchantStatus = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      merchantId: z.uuid(),
      status: z.enum(['ACTIVE', 'SUSPENDED', 'REJECTED']),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/merchants/{merchantId}/status', {
          params: { path: { merchantId: data.merchantId } },
          body: { status: data.status, reason: data.reason },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const createStore = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      merchantId: z.uuid(),
      name: z.string().trim().min(1).max(150),
      kind: z.string().regex(/^[A-Z][A-Z0-9_]{1,31}$/),
      cityId: z.uuid(),
      addressText: z.string().trim().min(5).max(500),
      lat: z.number().min(-90).max(90),
      lng: z.number().min(-180).max(180),
      deliveryMode: z.enum(['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM']),
      prepTimeMinutes: z.number().int().min(1).max(240),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const { merchantId, lat, lng, ...rest } = data;
        const res = await api.POST('/api/v1/admin/merchants/{merchantId}/stores', {
          params: { path: { merchantId } },
          body: { ...rest, location: { lat, lng } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Returns the one-time token; the page shows it once and never stores it. */
export const inviteMember = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      merchantId: z.uuid(),
      email: z.email(),
      role: z.enum(['OWNER', 'MANAGER', 'STAFF']),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ token: string; email: string; expiresAt: string }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/merchants/{merchantId}/invitations', {
          params: { path: { merchantId: data.merchantId } },
          body: { email: data.email, role: data.role, allBranches: true },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        const i = res.data.data;
        return { ok: true, token: i.token, email: i.email, expiresAt: String(i.expiresAt) };
      }),
    ),
  );

export const setStoreSuspension = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      suspended: z.boolean(),
      reason: z.string().trim().min(3).max(300),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/stores/{storeId}/suspension', {
          params: { path: { storeId: data.storeId } },
          body: { suspended: data.suspended, reason: data.reason },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Who delivers a branch's orders (T-WEB-021). Orders already placed keep their way. */
export const setStoreDeliveryMode = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      deliveryMode: z.enum(['PLATFORM_ONLY', 'STORE_ONLY', 'STORE_FIRST_THEN_PLATFORM']),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PATCH('/api/v1/admin/stores/{storeId}/admin-settings', {
          params: { path: { storeId: data.storeId } },
          body: { deliveryMode: data.deliveryMode },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Whether a branch counts its stock (T-WEB-021). Refused while open orders hold stock. */
export const setStoreInventoryMode = createServerFn({ method: 'POST' })
  .validator(
    z.object({ storeId: z.uuid(), inventoryMode: z.enum(['AVAILABILITY_ONLY', 'TRACKED']) }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PATCH('/api/v1/admin/stores/{storeId}/inventory-mode', {
          params: { path: { storeId: data.storeId } },
          body: { inventoryMode: data.inventoryMode },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Takes a person out of a merchant's team; the API wants a fresh sign-in and keeps one owner. */
export const removeMember = createServerFn({ method: 'POST' })
  .validator(z.object({ merchantId: z.uuid(), memberId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.DELETE('/api/v1/admin/merchants/{merchantId}/members/{memberId}', {
          params: { path: data },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export type StoreCoverage = components['schemas']['StoreCoverageDto'];

/** A branch's settings for orders for a later time; staff only read them (D-102). */
export const getStoreLaterOrders = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/stores/{storeId}/later-orders', {
          params: { path: { storeId: data.storeId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, value: res.data.data };
      }),
    ),
  );

/** A branch's delivery coverage (T-GEO-008). */
export const getStoreCoverage = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }): Promise<Result<{ coverage: StoreCoverage }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/stores/{storeId}/coverage', {
          params: { path: { storeId: data.storeId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, coverage: res.data.data };
      }),
    ),
  );

/** Replaces a branch's coverage; the API checks the areas belong to the branch's city. */
export const setStoreCoverage = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      mode: z.enum(['CITY_WIDE', 'SELECTED_AREAS']),
      areaIds: z.array(z.uuid()).max(200),
      maxDistanceMeters: z.number().int().min(100).max(100000).nullable(),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ coverage: StoreCoverage }>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PUT('/api/v1/admin/stores/{storeId}/coverage', {
          params: { path: { storeId: data.storeId } },
          body: {
            mode: data.mode,
            // The chosen areas are exclusions when city-wide, inclusions otherwise.
            ...(data.mode === 'CITY_WIDE'
              ? { excludedAreaIds: data.areaIds }
              : { includedAreaIds: data.areaIds }),
            maxDistanceMeters: data.maxDistanceMeters,
            reason: data.reason,
          },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, coverage: res.data.data };
      }),
    ),
  );

export type StoreProduct = components['schemas']['AdminProductDto'];

/** One page of a branch's products, also before the branch opens (D-069). */
export const listStoreProducts = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      q: z.string().trim().max(80).optional(),
      onlyMarked: z.boolean().optional(),
      cursor: z.uuid().optional(),
    }),
  )
  .handler(
    async ({ data }): Promise<Result<{ products: StoreProduct[]; nextCursor: string | null }>> =>
      authenticated(() =>
        withApi(async (api) => {
          const res = await api.GET('/api/v1/admin/stores/{storeId}/products', {
            params: {
              path: { storeId: data.storeId },
              query: {
                ...(data.q ? { q: data.q } : {}),
                ...(data.onlyMarked ? { requiresPrescription: 'true' as const } : {}),
                ...(data.cursor ? { cursor: data.cursor } : {}),
              },
            },
          });
          if (!res.data) {
            handleUnauthorized(res.response.status);
            return { ok: false, error: failureFrom(res.error) };
          }
          return { ok: true, products: res.data.data, nextCursor: res.data.meta.nextCursor };
        }),
      ),
  );

/** Sets or removes a product's prescription mark, with a reason for the audit log. */
export const setPrescriptionMark = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      productId: z.uuid(),
      required: z.boolean(),
      reason: z.string().trim().min(3).max(500),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const request = {
          params: { path: { storeId: data.storeId, productId: data.productId } },
          body: { reason: data.reason },
        };
        const res = data.required
          ? await api.POST(
              '/api/v1/admin/stores/{storeId}/products/{productId}/prescription-mark',
              request,
            )
          : await api.POST(
              '/api/v1/admin/stores/{storeId}/products/{productId}/prescription-clearance',
              request,
            );
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Takes down a branch picture that breaks the rules (T-MERCHANT-008). */
export const removeStorePicture = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      slot: z.enum(['logo', 'cover']),
      fileId: z.uuid(),
      reason: z.string().trim().min(3).max(300),
    }),
  )
  .handler(async ({ data: { storeId, slot, ...body } }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/stores/{storeId}/pictures/{slot}/removal', {
          params: { path: { storeId, slot } },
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

/** Takes down a product's picture that breaks the rules (T-MERCHANT-010). */
export const removeProductPicture = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      storeId: z.uuid(),
      productId: z.uuid(),
      fileId: z.uuid(),
      reason: z.string().trim().min(3).max(300),
    }),
  )
  .handler(async ({ data: { storeId, productId, ...body } }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST(
          '/api/v1/admin/stores/{storeId}/products/{productId}/picture-removal',
          { params: { path: { storeId, productId } }, body },
        );
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** What the merchant owes against the store debt limit (D-074). */
export const getStoreAccount = createServerFn({ method: 'GET' })
  .validator(z.object({ merchantId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/merchants/{merchantId}/account', {
          params: { path: { merchantId: data.merchantId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        return { ok: true as const, account: res.data.data };
      }),
    ),
  );
