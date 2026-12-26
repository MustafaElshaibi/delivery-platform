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
import type { UploadTicket } from './files.functions';

/**
 * Home banners (T-CONTENT-001). The API enforces `banners.manage`, the link's market and the
 * version of each change; the BFF only forwards the session.
 */

export type Banner = components['schemas']['BannerDto'];
export type BannerTargets = components['schemas']['BannerTargetsDto'];
type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

async function call<T>(
  request: (
    api: Parameters<Parameters<typeof withApi>[0]>[0],
  ) => Promise<{ data?: { data: T }; error?: unknown; response: Response }>,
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

const ofMarket = z.object({ marketId: z.uuid() });
const link = z.discriminatedUnion('type', [
  z.object({ type: z.literal('STORE'), storeId: z.uuid() }),
  z.object({ type: z.literal('STORE_TYPE'), storeTypeCode: z.string().min(2).max(32) }),
]);
const fields = z.object({
  imageFileId: z.uuid(),
  altAr: z.string().trim().min(1).max(150),
  altEn: z.string().trim().min(1).max(150),
  link: link.nullable(),
  startsAt: z.iso.datetime(),
  endsAt: z.iso.datetime(),
  position: z.number().int().min(0).max(100000),
  enabled: z.boolean(),
});

export const listBanners = createServerFn({ method: 'GET' })
  .validator(ofMarket)
  .handler(async ({ data }) =>
    call<Banner[]>((api) =>
      api.GET('/api/v1/admin/markets/{marketId}/banners', { params: { path: data } }),
    ),
  );

export const bannerTargets = createServerFn({ method: 'POST' })
  .validator(ofMarket.extend({ q: z.string().max(80).optional() }))
  .handler(async ({ data: { marketId, q } }) =>
    call<BannerTargets>((api) =>
      api.GET('/api/v1/admin/markets/{marketId}/banner-targets', {
        params: { path: { marketId }, query: q ? { q } : {} },
      }),
    ),
  );

export const startBannerUpload = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      contentType: z.enum(['image/png', 'image/jpeg', 'image/webp']),
      sizeBytes: z
        .number()
        .int()
        .min(1)
        .max(2 * 1024 * 1024),
      fileName: z.string().max(255).optional(),
    }),
  )
  .handler(async ({ data }) =>
    call<UploadTicket>((api) =>
      api.POST('/api/v1/files/uploads', { body: { purpose: 'HOME_BANNER', ...data } }),
    ),
  );

export const createBanner = createServerFn({ method: 'POST' })
  .validator(fields.extend({ marketId: z.uuid() }))
  .handler(async ({ data: { marketId, ...body } }) =>
    call<Banner>((api) =>
      api.POST('/api/v1/admin/markets/{marketId}/banners', {
        params: { path: { marketId } },
        body,
      }),
    ),
  );

export const updateBanner = createServerFn({ method: 'POST' })
  .validator(
    fields.partial().extend({ bannerId: z.uuid(), expectedVersion: z.number().int().min(0) }),
  )
  .handler(async ({ data: { bannerId, ...body } }) =>
    call<Banner>((api) =>
      api.PATCH('/api/v1/admin/banners/{bannerId}', { params: { path: { bannerId } }, body }),
    ),
  );

export const removeBanner = createServerFn({ method: 'POST' })
  .validator(z.object({ bannerId: z.uuid(), expectedVersion: z.number().int().min(0) }))
  .handler(async ({ data: { bannerId, ...body } }) =>
    call<components['schemas']['OkDto']>((api) =>
      api.POST('/api/v1/admin/banners/{bannerId}/removal', {
        params: { path: { bannerId } },
        body,
      }),
    ),
  );
