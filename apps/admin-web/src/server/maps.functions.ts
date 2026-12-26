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
 * Maps of the console (ADR-0052): the live dispatch map, branch coverage as shapes, and which map
 * to draw them on. The API enforces the permissions, rounds customers' positions in the list and
 * audits opening one delivery. GeoJSON travels as a string: the server-function serializer cannot
 * type arbitrary JSON.
 */

type Result<T> = { ok: true; value: T } | { ok: false; error: ApiFailure };

interface ApiResponse<T> {
  data?: { data: T };
  error?: unknown;
  response: Response;
}

async function call<T, V = T>(
  request: (api: Parameters<Parameters<typeof withApi>[0]>[0]) => Promise<ApiResponse<T>>,
  shape: (value: T) => V = (value) => value as unknown as V,
): Promise<Result<V>> {
  try {
    return await withApi(async (api) => {
      const res = await request(api);
      if (!res.data) {
        handleUnauthorized(res.response.status);
        return { ok: false as const, error: failureFrom(res.error) };
      }
      return { ok: true as const, value: shape(res.data.data) };
    });
  } catch (error) {
    if (error instanceof NotAuthenticatedError) throw redirect({ to: '/login' });
    throw error;
  }
}

const withText = <T extends { boundary: unknown }>({ boundary, ...area }: T) => ({
  ...area,
  boundaryJson: JSON.stringify(boundary),
});

export const mapTiles = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid().optional() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/maps/tiles', {
        params: { query: data.marketId ? { marketId: data.marketId } : {} },
      }),
    ),
  );

export const dispatchMap = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) => api.GET('/api/v1/admin/dispatch-map', { params: { query: data } })),
  );

export const dispatchMapPlaces = createServerFn({ method: 'GET' })
  .validator(z.object({ marketId: z.uuid() }))
  .handler(async ({ data }) =>
    call(
      (api) => api.GET('/api/v1/admin/dispatch-map/places', { params: { query: data } }),
      ({ areas, stores }) => ({ areas: areas.map(withText), stores }),
    ),
  );

/** Shows a customer's exact point, so the API writes who opened it to the audit log. */
export const dispatchMapDelivery = createServerFn({ method: 'GET' })
  .validator(z.object({ deliveryId: z.uuid() }))
  .handler(async ({ data }) =>
    call((api) =>
      api.GET('/api/v1/admin/dispatch-map/deliveries/{deliveryId}', { params: { path: data } }),
    ),
  );

export const storeCoverageMap = createServerFn({ method: 'GET' })
  .validator(z.object({ storeId: z.uuid() }))
  .handler(async ({ data }) =>
    call(
      (api) => api.GET('/api/v1/admin/stores/{storeId}/coverage-map', { params: { path: data } }),
      ({ areas, ...rest }) => ({ ...rest, areas: areas.map(withText) }),
    ),
  );
