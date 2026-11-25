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
 * Cities and service areas (T-GEO-001). The API enforces `geo.manage` (Operations and super
 * admins, D-017c), validates every boundary with PostGIS and audits each change; the BFF only
 * forwards the session.
 */

type Result<T> = ({ ok: true } & T) | { ok: false; error: ApiFailure };

async function authenticated<T>(fn: () => Promise<T>): Promise<T> {
  try {
    return await fn();
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

const status = z.enum(['ACTIVE', 'INACTIVE']);
/** Shape only; the API validates the geometry (rings, ranges, self-intersections). */
const boundary = z.object({
  type: z.enum(['Polygon', 'MultiPolygon']),
  coordinates: z.array(z.unknown()).min(1),
});

export const listCities = createServerFn({ method: 'GET' }).handler(async () =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.GET('/api/v1/admin/geo/cities');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, cities: res.data.data };
    }),
  ),
);

export const createCity = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      code: z.string().trim().min(2).max(50),
      nameAr: z.string().trim().min(1).max(100),
      nameEn: z.string().trim().min(1).max(100),
      timezone: z.string().trim().min(1).max(64),
      marketId: z.uuid(),
    }),
  )
  .handler(async ({ data }): Promise<Result<{ cityId: string }>> =>
    authenticated(() =>
      withApi(async (api) => {
        // New cities always start inactive; they are activated once their areas are ready.
        const res = await api.POST('/api/v1/admin/geo/cities', {
          body: { ...data, status: 'INACTIVE' },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true, cityId: res.data.data.id };
      }),
    ),
  );

export const setCityStatus = createServerFn({ method: 'POST' })
  .validator(z.object({ cityId: z.uuid(), status }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PATCH('/api/v1/admin/geo/cities/{cityId}', {
          params: { path: { cityId: data.cityId } },
          body: { status: data.status },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const listAreas = createServerFn({ method: 'GET' })
  .validator(z.object({ cityId: z.uuid() }))
  .handler(async ({ data }) =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.GET('/api/v1/admin/geo/cities/{cityId}/service-areas', {
          params: { path: { cityId: data.cityId } },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false as const, error: failureFrom(res.error) };
        }
        // GeoJSON travels as a string: the server-function serializer cannot type arbitrary JSON.
        const areas = res.data.data.map(({ boundary, ...area }) => ({
          ...area,
          boundaryJson: JSON.stringify(boundary),
        }));
        return { ok: true as const, areas };
      }),
    ),
  );

export const createArea = createServerFn({ method: 'POST' })
  .validator(
    z.object({ cityId: z.uuid(), name: z.string().trim().min(1).max(100), boundary, status }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/geo/cities/{cityId}/service-areas', {
          params: { path: { cityId: data.cityId } },
          body: { name: data.name, boundary: data.boundary, status: data.status },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const updateArea = createServerFn({ method: 'POST' })
  .validator(
    z
      .object({ areaId: z.uuid(), status: status.optional(), boundary: boundary.optional() })
      .refine((v) => v.status !== undefined || v.boundary !== undefined, 'Nothing to update'),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PATCH('/api/v1/admin/geo/service-areas/{areaId}', {
          params: { path: { areaId: data.areaId } },
          body: {
            ...(data.status ? { status: data.status } : {}),
            ...(data.boundary ? { boundary: data.boundary } : {}),
          },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

/** Markets = settlement regimes (D-004): currency and cash rounding (D-003a). */
export const listMarkets = createServerFn({ method: 'GET' }).handler(async () =>
  authenticated(() =>
    withApi(async (api) => {
      const res = await api.GET('/api/v1/admin/geo/markets');
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, markets: res.data.data };
    }),
  ),
);

export const createMarket = createServerFn({ method: 'POST' })
  .validator(
    z.object({
      code: z.string().trim().min(2).max(50),
      name: z.string().trim().min(1).max(100),
      currencyCode: z
        .string()
        .trim()
        .regex(/^[A-Za-z]{3}$/),
      cashRoundingMinor: z
        .string()
        .trim()
        .regex(/^[0-9]{1,7}$/),
    }),
  )
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.POST('/api/v1/admin/geo/markets', {
          body: { ...data, status: 'INACTIVE' },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );

export const setMarketStatus = createServerFn({ method: 'POST' })
  .validator(z.object({ marketId: z.uuid(), status }))
  .handler(async ({ data }): Promise<Result<object>> =>
    authenticated(() =>
      withApi(async (api) => {
        const res = await api.PATCH('/api/v1/admin/geo/markets/{marketId}', {
          params: { path: { marketId: data.marketId } },
          body: { status: data.status },
        });
        if (!res.data) {
          handleUnauthorized(res.response.status);
          return { ok: false, error: failureFrom(res.error) };
        }
        return { ok: true };
      }),
    ),
  );
